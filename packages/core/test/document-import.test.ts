import { describe, expect, it } from 'vitest';
import {
  CHAPTER_SPLIT_PRESETS,
  decodeText,
  deriveTitleFromFilename,
  documentFormatOf,
  docxToMarkdown,
  extractMarkdownTitle,
  importDocument,
  MAX_DOCUMENT_BYTES,
  naturalCompare,
  sortNaturally,
  splitTextIntoChapters,
  textToMarkdown,
  validateDocumentFile,
} from '../src/editor/document-import.js';
import {
  DOCX_ENTRY,
  documentXml,
  makeDocx,
  makeDocxEntries,
  makeStoredDocx,
} from './support/docx-fixture.js';

const encoder = new TextEncoder();

// 最小有效魔数样本（PNG / JPEG / WebP / GIF）
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const JPG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);
const GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00]);
const UNSUPPORTED_EMF_BYTES = new Uint8Array([0x01, 0x00, 0x00, 0x00, 0x58, 0x00, 0x00, 0x00]);

function paragraph(text: string): string {
  return `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

function drawingParagraph(relId: string, descr?: string): string {
  const docPr = descr ? `<wp:docPr id="1" name="Picture 1" descr="${descr}"/>` : '';
  return `<w:p><w:r><w:drawing><wp:inline>${docPr}<a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="${relId}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
}

function relsXml(items: Array<{ id: string; target: string; external?: boolean }>): string {
  const body = items
    .map(
      (item) =>
        `<Relationship Id="${item.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${item.target}"${
          item.external ? ' TargetMode="External"' : ''
        }/>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
}

function fakeFile(name: string, bytes: Uint8Array) {
  return {
    name,
    size: bytes.byteLength,
    arrayBuffer: async () => bytes.buffer as ArrayBuffer,
  };
}

describe('正文导入：txt / md 解码', () => {
  it('去掉 UTF-8 BOM，保留换行交给下一步规范化', () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...encoder.encode('# 标题\r\n\r\n正文  \r\n')]);
    const decoded = decodeText(bytes);
    expect(decoded.encoding).toBe('utf-8');
    expect(decoded.text.startsWith('\uFEFF')).toBe(false);
    expect(textToMarkdown(decoded.text)).toEqual({ text: '# 标题\n\n正文\n', paragraphs: 2 });
  });

  it('不是合法 UTF-8 时按 GB18030（GBK 超集）兜底', () => {
    expect(decodeText(new Uint8Array([0xc4, 0xe3, 0xba, 0xc3]))).toEqual({
      text: '你好',
      encoding: 'gb18030',
    });
  });

  it('识别 UTF-16 LE / BE 的 BOM', () => {
    const le = new Uint8Array([0xff, 0xfe, 0x60, 0x4f, 0x7d, 0x59]);
    expect(decodeText(le)).toEqual({ text: '你好', encoding: 'utf-16le' });
    const be = new Uint8Array([0xfe, 0xff, 0x4f, 0x60, 0x59, 0x7d]);
    expect(decodeText(be)).toEqual({ text: '你好', encoding: 'utf-16be' });
  });
});

describe('正文导入：txt / md 规范化与建议标题提取', () => {
  it('保留段内断行，连续空行压成一个，去掉首尾空行', () => {
    expect(textToMarkdown('\n\n第一行\n第二行\n\n\n\n第二段\n\n')).toEqual({
      text: '第一行\n第二行\n\n第二段\n',
      paragraphs: 2,
    });
  });

  it('纯空白文件得到空结果', () => {
    expect(textToMarkdown('  \n\n \t\n')).toEqual({ text: '', paragraphs: 0 });
  });

  it('提取首行 ATX 一级标题作为建议标题，二级标题与普通段落不提取', () => {
    expect(extractMarkdownTitle('# 博丽神社的午后\n\n正文')).toBe('博丽神社的午后');
    expect(extractMarkdownTitle('\n\n#   红雾异变  ###\n正文')).toBe('红雾异变');
    expect(extractMarkdownTitle('## 二级标题\n正文')).toBeUndefined();
    expect(extractMarkdownTitle('普通第一段\n# 后面才出现的标题')).toBeUndefined();
  });

  it('从文件名推导默认标题', () => {
    expect(deriveTitleFromFilename('第 2 话 雾雨宅.md')).toBe('第 2 话 雾雨宅');
    expect(deriveTitleFromFilename('folder/sub/chapter01.markdown')).toBe('chapter01');
    expect(deriveTitleFromFilename('纯文本.TXT')).toBe('纯文本');
  });
});

describe('正文导入：文件名与体积校验', () => {
  it('识别 txt / md / markdown / docx', () => {
    expect(documentFormatOf('正文.TXT')).toBe('txt');
    expect(documentFormatOf('正文.md')).toBe('md');
    expect(documentFormatOf('正文.MARKDOWN')).toBe('md');
    expect(documentFormatOf('正文.docx')).toBe('docx');
    expect(documentFormatOf('正文.pdf')).toBeNull();
  });

  it('错误文案是中文', () => {
    expect(validateDocumentFile({ name: 'a.doc', size: 10 })).toContain('另存为 .docx');
    expect(validateDocumentFile({ name: 'a.pdf', size: 10 })).toBe(
      '请选择 .txt、.md 或 .docx 文件',
    );
    expect(validateDocumentFile({ name: 'a.txt', size: 0 })).toBe('文件为空');
    expect(validateDocumentFile({ name: 'a.txt', size: MAX_DOCUMENT_BYTES + 1 })).toBe(
      '文件不能超过 20 MB',
    );
    expect(validateDocumentFile({ name: 'a.md', size: 128 })).toBeNull();
    expect(validateDocumentFile({ name: 'a.markdown', size: 128 })).toBeNull();
    expect(validateDocumentFile({ name: 'a.docx', size: 1024 })).toBeNull();
  });
});

describe('正文导入：docx 转 Markdown 与内嵌图片提取', () => {
  it('粗体 / 斜体 / 段内换行都保留，段落之间空一行', async () => {
    const body = [
      '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>粗体</w:t></w:r>',
      '<w:r><w:t>与</w:t></w:r>',
      '<w:r><w:rPr><w:i/></w:rPr><w:t>斜体</w:t></w:r></w:p>',
      '<w:p><w:r><w:t xml:space="preserve">第一行</w:t><w:br/><w:t>第二行</w:t></w:r></w:p>',
    ].join('');
    expect(await docxToMarkdown(await makeDocx(body))).toEqual({
      text: '**粗体**与*斜体*\n\n第一行\n第二行\n',
      paragraphs: 2,
    });
  });

  it('标题样式、无序列表、XML 实体', async () => {
    const body = [
      '<w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:t>标题</w:t></w:r></w:p>',
      '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>二级</w:t></w:r></w:p>',
      '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>',
      '<w:r><w:t>项目</w:t></w:r></w:p>',
      '<w:p><w:r><w:t>a &amp; b &lt;c&gt; &#x4F60;</w:t></w:r></w:p>',
    ].join('');
    expect(await docxToMarkdown(await makeDocx(body))).toEqual({
      text: '# 标题\n\n## 二级\n\n- 项目\n\na & b <c> 你\n',
      paragraphs: 4,
    });
  });

  it('跳过修订删除与域代码，并支持存储型（未压缩）条目', async () => {
    const body = [
      '<w:p><w:r><w:t>保留</w:t></w:r>',
      '<w:del w:id="1"><w:r><w:delText>删掉</w:delText></w:r></w:del></w:p>',
      '<w:p><w:r><w:instrText> TOC \\o "1-3" </w:instrText><w:t>正文</w:t></w:r></w:p>',
    ].join('');
    const result = await docxToMarkdown(await makeStoredDocx(body));
    expect(result.text).toContain('保留');
    expect(result.text).not.toContain('删掉');
    expect(result.text).not.toContain('TOC');
    expect(result.text).toContain('正文');
  });

  it('解析 word/_rels/document.xml.rels 与 word/media/*，按正文出现顺序提取内嵌图片', async () => {
    const body = [
      paragraph('第一段'),
      drawingParagraph('rIdImg2', '红魔馆大厅'),
      paragraph('第二段'),
      drawingParagraph('rIdImg1', '雾雨宅'),
      // 同一张图重复引用只提取一次
      drawingParagraph('rIdImg2'),
    ].join('');
    const bytes = await makeDocxEntries([
      { name: DOCX_ENTRY, xml: documentXml(body) },
      {
        name: 'word/_rels/document.xml.rels',
        xml: relsXml([
          { id: 'rIdImg1', target: 'media/image1.jpg' },
          { id: 'rIdImg2', target: '/word/media/image2.png' },
          { id: 'rIdExt', target: 'https://example.com/a.png', external: true },
        ]),
      },
      { name: 'word/media/image1.jpg', data: JPG_BYTES, method: 0 },
      { name: 'word/media/image2.png', data: PNG_BYTES },
    ]);

    const result = await docxToMarkdown(bytes);
    expect(result.text).toBe('第一段\n\n第二段\n');
    expect(result.paragraphs).toBe(2);
    expect(result.images).toHaveLength(2);
    expect(result.images?.[0]).toEqual({
      name: 'word/media/image2.png',
      ext: 'png',
      bytes: PNG_BYTES,
      alt: '红魔馆大厅',
    });
    expect(result.images?.[1]).toEqual({
      name: 'word/media/image1.jpg',
      ext: 'jpg',
      bytes: JPG_BYTES,
      alt: '雾雨宅',
    });
  });

  it('跳过不支持的矢量/未知图片格式并给出提示，同时保留 WebP / GIF', async () => {
    const body = [
      paragraph('正文'),
      drawingParagraph('rId1'),
      drawingParagraph('rId2'),
      drawingParagraph('rId3'),
    ].join('');
    const bytes = await makeDocxEntries([
      { name: DOCX_ENTRY, xml: documentXml(body) },
      {
        name: 'word/_rels/document.xml.rels',
        xml: relsXml([
          { id: 'rId1', target: 'media/pic1.emf' },
          { id: 'rId2', target: 'media/pic2.webp' },
          { id: 'rId3', target: 'media/pic3.gif' },
        ]),
      },
      { name: 'word/media/pic1.emf', data: UNSUPPORTED_EMF_BYTES },
      { name: 'word/media/pic2.webp', data: WEBP_BYTES },
      { name: 'word/media/pic3.gif', data: GIF_BYTES },
    ]);

    const result = await docxToMarkdown(bytes);
    expect(result.images?.map((img) => img.ext)).toEqual(['webp', 'gif']);
    expect(result.notices).toEqual(['已跳过 1 张不支持格式的内嵌图片（仅支持 PNG/JPG/WebP/GIF）']);
  });

  it('无 rels 时兜底按自然顺序提取 word/media/*，且纯图片 docx 允许导入', async () => {
    const bytes = await makeDocxEntries([
      { name: DOCX_ENTRY, xml: documentXml('<w:p/>') },
      { name: 'word/media/image10.png', data: PNG_BYTES },
      { name: 'word/media/image2.jpg', data: JPG_BYTES },
    ]);

    const result = await docxToMarkdown(bytes);
    expect(result.text).toBe('');
    expect(result.paragraphs).toBe(0);
    expect(result.images?.map((img) => img.name)).toEqual([
      'word/media/image2.jpg',
      'word/media/image10.png',
    ]);
  });

  it('错误路径给出中文文案', async () => {
    await expect(docxToMarkdown(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow('无法解析 .docx');
    const noBody = await makeDocxEntries([{ name: '[Content_Types].xml', xml: '<Types/>' }]);
    await expect(docxToMarkdown(noBody)).rejects.toThrow('没有正文');
    await expect(docxToMarkdown(await makeDocx('<w:p/>'))).rejects.toThrow('没有可导入的文字');
  });
});

describe('正文导入：importDocument 入口', () => {
  it('txt 返回格式、段数、字节数与提示', async () => {
    const bytes = encoder.encode('第一段\n\n第二段\n');
    expect(await importDocument(fakeFile('正文.txt', bytes))).toEqual({
      format: 'txt',
      text: '第一段\n\n第二段\n',
      paragraphs: 2,
      bytes: bytes.byteLength,
      notices: [],
    });
  });

  it('md / markdown 规范化换行并可选提取首行 # 标题为建议标题', async () => {
    const bytes = encoder.encode('# 幻想乡纪行\r\n\r\n第一段\r\n\r\n## 小节\r\n\r\n第二段  \r\n');
    const result = await importDocument(fakeFile('01.markdown', bytes));
    expect(result).toEqual({
      format: 'md',
      text: '# 幻想乡纪行\n\n第一段\n\n## 小节\n\n第二段\n',
      paragraphs: 4,
      bytes: bytes.byteLength,
      notices: [],
      suggestedTitle: '幻想乡纪行',
    });

    const noH1 = encoder.encode('直接进入正文\n\n第二段\n');
    const resultNoH1 = await importDocument(fakeFile('plain.md', noH1));
    expect(resultNoH1.format).toBe('md');
    expect(resultNoH1.suggestedTitle).toBeUndefined();
  });

  it('非 UTF-8 的 txt / md 附带解码提示', async () => {
    const gbk = new Uint8Array([0xc4, 0xe3, 0xba, 0xc3]);
    const result = await importDocument(fakeFile('gbk.txt', gbk));
    expect(result.text).toBe('你好\n');
    expect(result.notices).toEqual(['已按 GB18030（兼容 GBK/GB2312） 解码']);

    const mdResult = await importDocument(fakeFile('gbk.md', gbk));
    expect(mdResult.format).toBe('md');
    expect(mdResult.text).toBe('你好\n');
    expect(mdResult.notices).toEqual(['已按 GB18030（兼容 GBK/GB2312） 解码']);
  });

  it('docx 端到端（含内嵌图片）', async () => {
    const bytes = await makeDocxEntries([
      { name: DOCX_ENTRY, xml: documentXml(`${paragraph('正文')}${drawingParagraph('rId1')}`) },
      {
        name: 'word/_rels/document.xml.rels',
        xml: relsXml([{ id: 'rId1', target: 'media/image1.png' }]),
      },
      { name: 'word/media/image1.png', data: PNG_BYTES },
    ]);
    const result = await importDocument(fakeFile('正文.docx', bytes));
    expect(result.format).toBe('docx');
    expect(result.text).toBe('正文\n');
    expect(result.bytes).toBe(bytes.byteLength);
    expect(result.notices).toEqual([]);
    expect(result.images).toHaveLength(1);
    expect(result.images?.[0]?.ext).toBe('png');
  });

  it('非法文件在读取字节之前就被拒绝', async () => {
    let read = false;
    const file = {
      name: 'a.doc',
      size: 10,
      arrayBuffer: async () => {
        read = true;
        return new ArrayBuffer(0);
      },
    };
    await expect(importDocument(file)).rejects.toThrow('另存为 .docx');
    expect(read).toBe(false);
  });
});

describe('批量导入：文件名自然数排序', () => {
  it('阿拉伯数字按数值排序（第 2 话排在第 10 话前）', () => {
    const names = ['第 10 话.txt', '第 2 话.txt', '第 1 话.txt', '第 20 话.txt', '第 3 话.txt'];
    expect(sortNaturally(names, (n) => n)).toEqual([
      '第 1 话.txt',
      '第 2 话.txt',
      '第 3 话.txt',
      '第 10 话.txt',
      '第 20 话.txt',
    ]);
  });

  it('中文数字章节序号按数值排序（第二章排在第十章前）', () => {
    const names = ['第十一章.md', '第二章.md', '第十章.md', '第一章.md', '第二十三章.md'];
    expect(sortNaturally(names, (n) => n)).toEqual([
      '第一章.md',
      '第二章.md',
      '第十章.md',
      '第十一章.md',
      '第二十三章.md',
    ]);
  });

  it('英文编号与混合零填充稳定排序且不修改原数组', () => {
    const input = ['ch10.md', 'ch2.md', 'ch01.md', 'ch100.md'];
    const sorted = sortNaturally(input, (n) => n);
    expect(sorted).toEqual(['ch01.md', 'ch2.md', 'ch10.md', 'ch100.md']);
    expect(input).toEqual(['ch10.md', 'ch2.md', 'ch01.md', 'ch100.md']);
    expect(naturalCompare('ep2', 'ep10')).toBeLessThan(0);
    expect(naturalCompare('ep10', 'ep2')).toBeGreaterThan(0);
    expect(naturalCompare('ep2', 'ep2')).toBe(0);
  });
});

describe('批量导入：长文本自动拆章（splitTextIntoChapters）', () => {
  it('按默认规则拆分中文章节，并保留首章前的导语为序言', () => {
    const raw = [
      '这是一段开篇导语。',
      '',
      '第一章 红雾起',
      '博丽神社的清晨很安静。',
      '他在第二章里并没有出现。',
      '',
      '第 2 话 雾雨宅',
      '魔理沙正在整理魔导书。',
      '',
      '尾声',
      '异变结束了。',
    ].join('\n');

    const chapters = splitTextIntoChapters(raw);
    expect(chapters).toHaveLength(4);
    expect(chapters.map((c) => c.title)).toEqual([
      '序言',
      '第一章 红雾起',
      '第 2 话 雾雨宅',
      '尾声',
    ]);
    expect(chapters.map((c) => c.index)).toEqual([1, 2, 3, 4]);
    // 句中出现「第二章」不会误拆
    expect(chapters[1]?.content).toContain('他在第二章里并没有出现。');
    expect(chapters[1]?.wordCount).toBeGreaterThan(0);
    expect(chapters[3]?.content).toBe('异变结束了。\n');
  });

  it('支持自定义正则（如 第[一二三四五六七八九十百千0-9]+[章话节回]）', () => {
    const raw = [
      '第一回 初遇',
      '正文一',
      '',
      '第二回 重逢',
      '正文二',
      '',
      '第10节 终局',
      '正文三',
    ].join('\n');

    const chapters = splitTextIntoChapters(raw, '第[一二三四五六七八九十百千0-9]+[章话节回]');
    expect(chapters.map((c) => c.title)).toEqual(['第一回 初遇', '第二回 重逢', '第10节 终局']);
    expect(chapters.map((c) => c.content)).toEqual(['正文一\n', '正文二\n', '正文三\n']);
  });

  it('支持 Markdown 标题预设并剥离 # 前缀', () => {
    const mdPreset = CHAPTER_SPLIT_PRESETS.find((p) => p.id === 'md-heading');
    const raw = '# 第一幕\n\n内容 A\n\n## 第二幕\n\n内容 B\n';
    const chapters = splitTextIntoChapters(raw, mdPreset?.pattern);
    expect(chapters.map((c) => c.title)).toEqual(['第一幕', '第二幕']);
    expect(chapters.map((c) => c.content)).toEqual(['内容 A\n', '内容 B\n']);
  });

  it('无命中时整篇作为单章返回；空白文本返回空数组；非法正则抛中文错', () => {
    expect(splitTextIntoChapters('   \n\n ')).toEqual([]);
    const single = splitTextIntoChapters('没有任何章节标题的一段正文。\n\n第二段。');
    expect(single).toHaveLength(1);
    expect(single[0]?.title).toBe('正文');
    expect(single[0]?.wordCount).toBeGreaterThan(0);

    expect(() => splitTextIntoChapters('第一章\n正文', '[unclosed')).toThrow('正则表达式无效');
  });
});
