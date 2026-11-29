import { describe, expect, it } from 'vitest';
import { readImportFiles } from '../src/editor/import-file.js';
import { makeDocx } from './support/docx-fixture.js';
import { makePdf } from './support/pdf-fixture.js';

const encoder = new TextEncoder();
const signal = (): AbortSignal => new AbortController().signal;

/** 只实现 readImportFiles 用到的部分，避免测试依赖真实 File */
function fakeFile(name: string, bytes: Uint8Array): File {
  return {
    name,
    size: bytes.byteLength,
    arrayBuffer: async () => bytes.buffer as ArrayBuffer,
  } as unknown as File;
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const PNG_B = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 2]);

describe('本地文件导入：文本与 Markdown', () => {
  it('preservesMarkdownAndChinese', async () => {
    const markdown = fakeFile('月面.md', encoder.encode('# 第一章 月面\n\n中文正文\n\n第二段'));
    const resolved = await readImportFiles([markdown], 'text', signal());

    expect(resolved.source.title).toBe('月面');
    expect(resolved.source.blocks.map((block) => block.markdown)).toEqual(['', '中文正文', '第二段']);
    expect(resolved.source.blocks[0]?.heading).toBe('第一章 月面');
    expect(resolved.assets).toEqual([]);

    // GB18030 的「中文」
    const gbk = fakeFile('gbk.txt', new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]));
    const second = await readImportFiles([gbk], 'text', signal());
    expect(second.source.blocks.map((block) => block.markdown)).toEqual(['中文']);
    expect(second.source.warnings.join('')).toContain('GB18030');
  });
});

describe('本地文件导入：DOCX 图片顺序', () => {
  it('docxReadsImagesInRelationshipOrder', async () => {
    const docx = makeDocx({
      paragraphs: [
        { text: '前' },
        { imageRelationId: 'rId2' },
        { text: '后' },
        { imageRelationId: 'rId1' },
      ],
      relationships: { rId1: 'media/a.png', rId2: 'media/b.png' },
      images: { 'media/a.png': PNG, 'media/b.png': PNG_B },
      relationshipOrder: ['rId1', 'rId2'],
    });

    const resolved = await readImportFiles([fakeFile('图文.docx', docx)], 'images', signal());

    expect(resolved.source.blocks).toHaveLength(4);
    expect(resolved.assets).toHaveLength(2);
    // 资源按正文首次出现的顺序，而不是 rels 顺序
    expect(resolved.source.blocks[1]?.imageIds).toEqual([resolved.assets[0]?.id]);
    expect(resolved.source.blocks[3]?.imageIds).toEqual([resolved.assets[1]?.id]);

    const first = new Uint8Array(await resolved.assets[0]!.file.arrayBuffer());
    const second = new Uint8Array(await resolved.assets[1]!.file.arrayBuffer());
    expect(Array.from(first)).toEqual(Array.from(PNG_B));
    expect(Array.from(second)).toEqual(Array.from(PNG));
  });
});

describe('本地文件导入：PDF', () => {
  it('mixedPdfReportsBlankPages', { timeout: 30_000 }, async () => {
    const pdf = makePdf(['First page', '', 'Third page']);
    const resolved = await readImportFiles([fakeFile('扫描件.pdf', pdf)], 'text', signal());

    expect(resolved.source.blocks.map((block) => block.markdown)).toEqual(['First page', 'Third page']);
    expect(resolved.source.warnings.some((warning) => warning.includes('第 2 页'))).toBe(true);
    expect(resolved.assets).toEqual([]);
  });

  it('capsPdfAndRejectsEncryptedFile', { timeout: 60_000 }, async () => {
    const tooMany = makePdf(Array.from({ length: 101 }, () => 'page'));
    await expect(readImportFiles([fakeFile('长篇.pdf', tooMany)], 'text', signal())).rejects.toThrow(
      /超过 100 页/,
    );

    const encrypted = makePdf(['secret'], { encrypt: true });
    await expect(readImportFiles([fakeFile('加密.pdf', encrypted)], 'text', signal())).rejects.toThrow(
      /密码/,
    );
  });
});

describe('本地文件导入：图片多选', () => {
  it('keepsImageSelectionOrder', async () => {
    const files = [fakeFile('b.png', PNG_B), fakeFile('a.png', PNG)];
    const resolved = await readImportFiles(files, 'images', signal());

    expect(resolved.assets.map((asset) => asset.file.name)).toEqual(['b.png', 'a.png']);
    expect(resolved.source.blocks.map((block) => block.imageIds)).toEqual(
      resolved.assets.map((asset) => [asset.id]),
    );
    expect(resolved.source.coverId).toBe(resolved.assets[0]?.id);

    await expect(readImportFiles(files, 'text', signal())).rejects.toThrow(/图片/);
  });
});
