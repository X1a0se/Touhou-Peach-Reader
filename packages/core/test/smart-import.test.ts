import { describe, expect, it } from 'vitest';
import {
  buildImportPlan,
  type ImportBlock,
  type ImportOptions,
  type ImportSource,
} from '../src/editor/smart-import.js';

function block(id: string, markdown: string, imageIds: string[] = [], heading?: string): ImportBlock {
  return heading === undefined ? { id, markdown, imageIds } : { id, markdown, imageIds, heading };
}

function source(blocks: ImportBlock[], extra: Partial<ImportSource> = {}): ImportSource {
  return { title: '测试短篇', blocks, warnings: [], ...extra };
}

function options(over: Partial<ImportOptions> = {}): ImportOptions {
  return { mode: 'short', content: 'text', ocrPlacement: 'after', ...over };
}

describe('AI 导入预览：分章', () => {
  it('shortKeepsOneChapter', () => {
    const plan = buildImportPlan(
      source([block('b1', '第一段'), block('b2', '第二段'), block('b3', '第三段')], {
        url: 'https://example.com/a',
        authorName: 'zun',
      }),
      options(),
    );

    expect(plan.mode).toBe('short');
    expect(plan.chapters).toHaveLength(1);
    expect(plan.chapters[0]?.blockIds).toEqual(['b1', 'b2', 'b3']);
    expect(plan.chapters[0]?.markdown).toBe('第一段\n\n第二段\n\n第三段');
    expect(plan.sourceUrl).toBe('https://example.com/a');
    expect(plan.authorName).toBe('zun');
  });

  it('seriesSplitsOnBlocks', () => {
    const plan = buildImportPlan(
      source([block('b1', '桃'.repeat(2000)), block('b2', '桃'.repeat(2000)), block('b3', '桃'.repeat(100))]),
      options({ mode: 'series' }),
    );

    expect(plan.chapters).toHaveLength(2);
    const ids = plan.chapters.flatMap((chapter) => chapter.blockIds);
    expect(ids).toEqual(['b1', 'b2', 'b3']);
    expect(new Set(ids).size).toBe(ids.length);
    expect(plan.chapters[0]?.blockIds).toEqual(['b1', 'b2']);
    expect(plan.chapters[1]?.blockIds).toEqual(['b3']);
  });

  it('keepsExplicitHeadings', () => {
    const plan = buildImportPlan(
      source([
        block('b1', '引子'),
        block('b2', '第二章正文', [], '第二章 月面'),
        block('b3', '第二章续'),
      ]),
      options({ mode: 'series' }),
    );

    expect(plan.chapters).toHaveLength(2);
    expect(plan.chapters[0]?.blockIds).toEqual(['b1']);
    expect(plan.chapters[1]?.blockIds).toEqual(['b2', 'b3']);
    expect(plan.chapters[1]?.title).toContain('第二章 月面');
  });

  it('groupsImageOnlySeriesByTwenty', () => {
    const images = Array.from({ length: 21 }, (_unused, index) => index + 1);
    const blocks = images.map((number) => block('b' + number, '', ['img-' + number]));
    const plan = buildImportPlan(source(blocks), options({ mode: 'series', content: 'images' }));

    expect(plan.chapters).toHaveLength(2);
    expect(plan.chapters[0]?.imageIds).toHaveLength(20);
    expect(plan.chapters[1]?.imageIds).toHaveLength(1);
    expect(plan.chapters.flatMap((chapter) => chapter.imageIds)).toEqual(
      images.map((number) => 'img-' + number),
    );
  });
});

describe('AI 导入预览：图片与 OCR', () => {
  it('ocrKeepsUnrecognizedImages', () => {
    const plan = buildImportPlan(
      source(
        [
          block('b1', '正文一', ['img-1', 'img-2']),
          block('b2', '正文二', ['img-3']),
        ],
        { coverId: 'img-1' },
      ),
      options({ content: 'ocr' }),
      new Map([
        ['img-1', '封面上的字'],
        ['img-2', '图二的字'],
      ]),
    );

    const chapter = plan.chapters[0];
    expect(plan.coverId).toBe('img-1');
    expect(chapter?.imageIds).toEqual(['img-3']);
    expect(chapter?.markdown).toContain('封面上的字');
    expect(chapter?.markdown).toContain('图二的字');
    expect(plan.warnings.some((warning) => warning.includes('img-3'))).toBe(true);
  });

  it('placesOcrBeforeAfterAndOnly', () => {
    const blocks = [block('b1', '正文', ['img-1'])];
    const ocr = new Map([['img-1', '识别文字']]);

    const before = buildImportPlan(source(blocks), options({ content: 'ocr', ocrPlacement: 'before' }), ocr);
    expect(before.chapters[0]?.markdown).toBe('识别文字\n\n正文');

    const after = buildImportPlan(source(blocks), options({ content: 'ocr', ocrPlacement: 'after' }), ocr);
    expect(after.chapters[0]?.markdown).toBe('正文\n\n识别文字');

    const only = buildImportPlan(source(blocks), options({ content: 'ocr', ocrPlacement: 'only' }), ocr);
    expect(only.chapters[0]?.markdown).toBe('识别文字');
    expect(only.chapters[0]?.imageIds).toEqual([]);
  });
});

describe('AI 导入预览：边界', () => {
  it('truncatesTitleToSchemaLimit', () => {
    const plan = buildImportPlan(
      source([block('b1', '正文')], { title: '长'.repeat(400) }),
      options({ mode: 'series' }),
    );

    expect(plan.title).toHaveLength(300);
    for (const chapter of plan.chapters) {
      expect(chapter.title.length).toBeGreaterThan(0);
      expect(chapter.title.length).toBeLessThanOrEqual(300);
    }
  });

  it('rejectsEmptySource', () => {
    expect(() => buildImportPlan(source([block('b1', '', [])]), options())).toThrow(/没有可导入的内容/);
    expect(() => buildImportPlan(source([]), options())).toThrow(/没有可导入的内容/);
  });
});
