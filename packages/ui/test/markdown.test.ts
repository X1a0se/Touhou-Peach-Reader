import { describe, expect, it } from 'vitest';
import {
  isSafeMarkdownUrl,
  parseInlineTokens,
  parseMarkdownDocument,
  splitHighlightSegments,
} from '../src/components/markdown-parser.js';

describe('Markdown 行内解析', () => {
  it('解析删除线 ~~text~~、粗斜体 ***text***、粗体 ** 与斜体 *', () => {
    const tokens = parseInlineTokens('普通 ***粗斜体*** 与 ~~删除~~ 以及 **粗体** 和 *斜体*');
    expect(tokens).toEqual([
      { kind: 'text', text: '普通 ' },
      { kind: 'boldItalic', children: [{ kind: 'text', text: '粗斜体' }] },
      { kind: 'text', text: ' 与 ' },
      { kind: 'strike', children: [{ kind: 'text', text: '删除' }] },
      { kind: 'text', text: ' 以及 ' },
      { kind: 'bold', children: [{ kind: 'text', text: '粗体' }] },
      { kind: 'text', text: ' 和 ' },
      { kind: 'italic', children: [{ kind: 'text', text: '斜体' }] },
    ]);
  });

  it('解析日译同人文常用注音语法 {汉字|假名} 与 ｜汉字《假名》', () => {
    const tokens = parseInlineTokens(
      '前往{幻想乡|げんそうきょう}的｜博丽神社《はくれいじんじゃ》吧',
    );
    expect(tokens).toEqual([
      { kind: 'text', text: '前往' },
      { kind: 'ruby', base: '幻想乡', ruby: 'げんそうきょう' },
      { kind: 'text', text: '的' },
      { kind: 'ruby', base: '博丽神社', ruby: 'はくれいじんじゃ' },
      { kind: 'text', text: '吧' },
    ]);
  });

  it('支持粗体内部嵌套注音，且行内代码内不做格式解析', () => {
    const tokens = parseInlineTokens('**{红魔馆|こうまかん}** 与 `{不解析|code}`');
    expect(tokens).toEqual([
      { kind: 'bold', children: [{ kind: 'ruby', base: '红魔馆', ruby: 'こうまかん' }] },
      { kind: 'text', text: ' 与 ' },
      { kind: 'code', text: '{不解析|code}' },
    ]);
  });

  it('过滤危险协议链接，保持不注入任意 HTML 的安全原则', () => {
    expect(isSafeMarkdownUrl('https://example.com')).toBe(true);
    expect(isSafeMarkdownUrl('mailto:test@example.com')).toBe(true);
    expect(isSafeMarkdownUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeMarkdownUrl('data:text/html,<script>alert(1)</script>')).toBe(false);

    const tokens = parseInlineTokens('[点我](javascript:alert(1)) 与 <b>原生标签</b>');
    expect(tokens).toEqual([
      { kind: 'text', text: '点我' },
      { kind: 'text', text: ' 与 <b>原生标签</b>' },
    ]);
  });
});

describe('Markdown 块级解析：脚注与本地插图', () => {
  it('按正文引用顺序为脚注编号，支持多行缩进续行定义', () => {
    const source = [
      '第一句引用了后定义的脚注[^b]，然后才是[^a]。',
      '',
      '[^a]: 这是第一条定义。',
      '[^b]: 这是第二条定义，',
      '  并且有缩进续行。',
    ].join('\n');

    const doc = parseMarkdownDocument(source);
    expect(doc.blocks).toHaveLength(1);
    expect(doc.blocks[0]?.kind).toBe('paragraph');
    expect(doc.footnoteNumbers.get('b')).toBe(1);
    expect(doc.footnoteNumbers.get('a')).toBe(2);
    expect(doc.footnotes).toEqual([
      { id: 'b', number: 1, text: '这是第二条定义， 并且有缩进续行。' },
      { id: 'a', number: 2, text: '这是第一条定义。' },
    ]);
  });

  it('解析独立与行内本地插图 ![配文](tpr-image://<id>) 并按出现顺序去重提取', () => {
    const source = [
      '开篇段落。',
      '',
      '![红魔馆正门](tpr-image://i_img001)',
      '',
      '行内再引用 ![小图](tpr-image://i_img002) 与重复 ![再见](tpr-image://i_img001)。',
    ].join('\n');

    const doc = parseMarkdownDocument(source);
    expect(doc.blocks).toEqual([
      { kind: 'paragraph', lines: ['开篇段落。'] },
      { kind: 'image', imageId: 'i_img001', alt: '红魔馆正门' },
      {
        kind: 'paragraph',
        lines: ['行内再引用 ![小图](tpr-image://i_img002) 与重复 ![再见](tpr-image://i_img001)。'],
      },
    ]);
    expect(doc.inlineImageIds).toEqual(['i_img001', 'i_img002']);
  });

  it('开启 singleLineBreakParagraphs 时将单换行中文正文拆分为独立段落块', () => {
    const source = '第一段正文。\n第二段正文。\n第三段正文。';
    expect(parseMarkdownDocument(source).blocks).toEqual([
      { kind: 'paragraph', lines: ['第一段正文。', '第二段正文。', '第三段正文。'] },
    ]);
    expect(parseMarkdownDocument(source, { singleLineBreakParagraphs: true }).blocks).toEqual([
      { kind: 'paragraph', lines: ['第一段正文。'] },
      { kind: 'paragraph', lines: ['第二段正文。'] },
      { kind: 'paragraph', lines: ['第三段正文。'] },
    ]);
  });
});

describe('文内查找高亮分段 splitHighlightSegments', () => {
  it('大小写不敏感切分多处命中', () => {
    expect(splitHighlightSegments('Reimu met reimu at Hakurei', 'REIMU')).toEqual([
      { text: 'Reimu', match: true },
      { text: ' met ', match: false },
      { text: 'reimu', match: true },
      { text: ' at Hakurei', match: false },
    ]);
  });

  it('空查询或无命中时原样返回不切分', () => {
    expect(splitHighlightSegments('博丽灵梦', '   ')).toEqual([{ text: '博丽灵梦', match: false }]);
    expect(splitHighlightSegments('博丽灵梦', '魔理沙')).toEqual([
      { text: '博丽灵梦', match: false },
    ]);
  });
});
