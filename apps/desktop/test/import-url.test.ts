import { afterEach, describe, expect, it } from 'vitest';
import {
  MAX_URL_HTML_BYTES,
  readImportUrl,
  setUrlFetcher,
  type UrlFetchResult,
  type UrlFetcher,
} from '../src/editor/import-url.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function paragraph(text: string): string {
  return '<p>' + text.repeat(4) + '</p>';
}

function articleHtml(): string {
  return [
    '<html><head><meta charset="utf-8"><title>文章标题</title></head><body>',
    '<article>',
    '<h1>东方同人写作笔记</h1>',
    paragraph('第一段用来让可读性算法相信这是正文内容。'),
    paragraph('第二段继续补充。'),
    '<figure><img src="/images/one.png" alt="一"><figcaption>第一张图</figcaption></figure>',
    paragraph('第三段在图片之后。'),
    '<p><img src="/images/two.png" alt="二"></p>',
    '<p>第四段带链接 <a href="/more">更多</a>。</p>',
    '<img src="/images/three.png" alt="三">',
    '</article></body></html>',
  ].join('');
}

function textResult(url: string, contentType: string, body: string): UrlFetchResult {
  return { url, contentType, bytes: new TextEncoder().encode(body) };
}

type Calls = { page: string[]; image: string[] };

function fakeFetcher(page: UrlFetchResult, images: Map<string, UrlFetchResult>, calls: Calls): UrlFetcher {
  return {
    async page(url) {
      calls.page.push(url);
      return page;
    },
    async image(url) {
      calls.image.push(url);
      const found = images.get(url);
      if (found === undefined) throw new Error('404');
      return found;
    },
  };
}

afterEach(() => {
  setUrlFetcher(null);
});

describe('readImportUrl', () => {
  it('extractsArticleAndKeepsImageOrder', async () => {
    const calls: Calls = { page: [], image: [] };
    const base = 'https://example.com/post/1';
    const images = new Map<string, UrlFetchResult>([
      ['https://example.com/images/one.png', { url: 'https://example.com/images/one.png', contentType: 'image/png', bytes: PNG }],
      ['https://example.com/images/two.png', { url: 'https://example.com/images/two.png', contentType: 'image/png', bytes: PNG }],
      ['https://example.com/images/three.png', { url: 'https://example.com/images/three.png', contentType: 'image/png', bytes: PNG }],
    ]);
    setUrlFetcher(fakeFetcher(textResult(base, 'text/html; charset=utf-8', articleHtml()), images, calls));

    const result = await readImportUrl(base, 'text', new AbortController().signal);

    expect(calls.page).toEqual([base]);
    expect(result.source.url).toBe(base);
    expect(result.source.title).toBe('文章标题');
    expect(result.source.blocks.length).toBeGreaterThan(0);
    expect(result.source.blocks.flatMap((block) => block.imageIds)).toEqual([
      'url-image-1',
      'url-image-2',
      'url-image-3',
    ]);
    expect(result.assets.map((asset) => asset.id)).toEqual([
      'url-image-1',
      'url-image-2',
      'url-image-3',
    ]);
    expect(result.assets[0]?.file.type).toBe('image/png');
    expect(result.source.coverId).toBe('url-image-1');
    const text = result.source.blocks.map((block) => block.markdown).join('\n');
    expect(text).toContain('第一段');
    expect(text).toContain('第三段在图片之后');
    expect(text).toContain('[更多](https://example.com/more)');
  });

  it('deniesNonPublicDestinationsAndRedirects', async () => {
    const calls: Calls = { page: [], image: [] };
    setUrlFetcher(
      fakeFetcher(textResult('http://127.0.0.1/admin', 'text/html', articleHtml()), new Map(), calls),
    );

    await expect(
      readImportUrl('https://example.com/post', 'text', new AbortController().signal),
    ).rejects.toThrow(/内网|本机/);
    expect(calls.page).toEqual(['https://example.com/post']);

    await expect(
      readImportUrl('http://localhost:8080/x', 'text', new AbortController().signal),
    ).rejects.toThrow(/内网|本机/);

    await expect(
      readImportUrl('http://192.168.1.20/x', 'text', new AbortController().signal),
    ).rejects.toThrow(/内网|本机/);

    await expect(
      readImportUrl('file:///C:/Windows/win.ini', 'text', new AbortController().signal),
    ).rejects.toThrow(/http/);
  });

  it('rejectsOversizeAndOffersFileFallback', async () => {
    const calls: Calls = { page: [], image: [] };
    const huge = new Uint8Array(MAX_URL_HTML_BYTES + 1);
    setUrlFetcher(
      fakeFetcher({ url: 'https://example.com/big', contentType: 'text/html', bytes: huge }, new Map(), calls),
    );

    await expect(
      readImportUrl('https://example.com/big', 'text', new AbortController().signal),
    ).rejects.toThrow(/5 MB/);
    await expect(
      readImportUrl('https://example.com/big', 'text', new AbortController().signal),
    ).rejects.toThrow(/保存成文件/);
  });
});
