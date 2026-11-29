import { afterEach, describe, expect, it } from 'vitest';
import { readImportUrl, setUrlFetcher } from '../src/editor/import-url.js';
import {
  onlineIdentityWarnings,
  onlineOpFilter,
  parseTiebaUrl,
  readTiebaImport,
  setTiebaFetcher,
  type TiebaFetcher,
  type TiebaThread,
} from '../src/editor/import-tieba.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const URL_BASE = 'https://tieba.baidu.com/p/9000000001';

function thread(overrides: Partial<TiebaThread>): TiebaThread {
  return {
    tid: '9000000001',
    url: URL_BASE,
    title: '去身份化的样本贴',
    authorName: '楼主',
    authorId: 'op-1',
    totalPages: 1,
    crawledPages: 1,
    floors: [],
    ...overrides,
  };
}

type Calls = { thread: string[]; image: string[] };

function fakeFetcher(data: TiebaThread, calls: Calls, failing: Set<string> = new Set()): TiebaFetcher {
  return {
    async thread(tid) {
      calls.thread.push(tid);
      return data;
    },
    async image(url) {
      calls.image.push(url);
      if (failing.has(url)) throw new Error('HTTP 404');
      return { bytes: PNG, contentType: 'image/png' };
    },
  };
}

afterEach(() => {
  setTiebaFetcher(null);
});

describe('readTiebaImport', () => {
  it('onlyKeepsOriginalPosterAndDropsReplies', async () => {
    const calls: Calls = { thread: [], image: [] };
    setTiebaFetcher(
      fakeFetcher(
        thread({
          floors: [
            { floor: 1, text: '第一楼正文', images: [{ url: 'https://tiebapic.baidu.com/a.jpg' }] },
            { floor: 2, text: '路人的插话', authorId: 'other-9' },
            { floor: 3, text: '楼主第二楼', authorId: 'op-1' },
            { floor: 3, text: '楼中楼的回复', authorId: 'other-9' },
            { floor: 4, text: '', images: [], authorId: 'op-1' },
            { floor: 5, text: '楼主第三楼', authorId: 'op-1' },
          ],
        }),
        calls,
      ),
    );

    const result = await readTiebaImport(URL_BASE, 'text', new AbortController().signal);

    expect(calls.thread).toEqual(['9000000001']);
    expect(result.source.blocks.map((block) => block.id)).toEqual([
      'tieba-floor-1',
      'tieba-floor-3',
      'tieba-floor-5',
    ]);
    const text = result.source.blocks.map((block) => block.markdown).join('\n');
    expect(text).toContain('第一楼正文');
    expect(text).toContain('楼主第二楼');
    expect(text).toContain('楼主第三楼');
    expect(text).not.toContain('路人的插话');
    expect(text).not.toContain('楼中楼的回复');
    expect(result.source.title).toBe('去身份化的样本贴');
    expect(result.source.authorName).toBe('楼主');
  });

  it('deduplicatesFloorsAndSharesCover', async () => {
    const calls: Calls = { thread: [], image: [] };
    const shared = 'https://tiebapic.baidu.com/cover.jpg';
    setTiebaFetcher(
      fakeFetcher(
        thread({
          floors: [
            { floor: 1, text: '顺序里第一次出现', images: [{ url: shared }] },
            { floor: 1, text: '重复楼层，应当被丢掉', images: [{ url: shared }] },
            { floor: 2, text: '第二楼复用同一张图', images: [{ url: shared }] },
            { floor: 3, text: '第三楼换一张', images: [{ url: 'https://tiebapic.baidu.com/b.jpg' }] },
          ],
        }),
        calls,
      ),
    );

    const result = await readTiebaImport(URL_BASE, 'text', new AbortController().signal);

    expect(calls.image.filter((url) => url === shared)).toHaveLength(1);
    expect(result.assets.map((asset) => asset.id)).toEqual(['tieba-image-1', 'tieba-image-2']);
    expect(result.source.coverId).toBe('tieba-image-1');
    const ids = result.source.blocks.flatMap((block) => block.imageIds);
    expect(ids).toEqual(['tieba-image-1', 'tieba-image-1', 'tieba-image-2']);
    expect(result.source.blocks[0]?.markdown).toBe('顺序里第一次出现');
  });

  it('reportsIncompletePagination', async () => {
    const calls: Calls = { thread: [], image: [] };
    setTiebaFetcher(
      fakeFetcher(
        thread({
          totalPages: 5,
          crawledPages: 3,
          floors: [
            { floor: 1, text: '第一页的楼' },
            { floor: 2, text: '第三页的楼' },
          ],
        }),
        calls,
      ),
    );

    const result = await readTiebaImport(URL_BASE, 'text', new AbortController().signal);

    const warnings = result.source.warnings.join('\n');
    expect(warnings).toContain('共 5 页');
    expect(warnings).toContain('只抓到 3 页');
    expect(warnings).toContain('第 4、5 页');
    // 缺页只提示，不丢已经抓到的内容
    expect(result.source.blocks).toHaveLength(2);
  });

  it('roundTripsTextWithoutReplacementCharacters', async () => {
    const calls: Calls = { thread: [], image: [] };
    setTiebaFetcher(
      fakeFetcher(
        thread({
          floors: [
            {
              floor: 1,
              text: '&nbsp;第一段&#39;引号&rdquo;\r\n\r\n\r\n第二段\u200b零宽\u0000控制符',
            },
            { floor: 2, text: '第三段 &#x4e1c;&#26041;' },
          ],
        }),
        calls,
      ),
    );

    const result = await readTiebaImport(URL_BASE, 'text', new AbortController().signal);
    const text = result.source.blocks.map((block) => block.markdown).join('\n');

    expect(text).not.toContain('\uFFFD');
    expect(text).not.toContain('\r');
    expect(text).not.toContain('\u0000');
    expect(text).not.toContain('\u200b');
    expect(text).toContain("第一段'引号”");
    expect(text).toContain('第二段零宽控制符');
    expect(text).toContain('第三段 东方');
    expect(text.startsWith('第一段')).toBe(true);

    setTiebaFetcher(
      fakeFetcher(thread({ floors: [{ floor: 1, text: '被截断的\uFFFD正文' }] }), calls),
    );
    await expect(
      readTiebaImport(URL_BASE, 'text', new AbortController().signal),
    ).rejects.toThrow(/乱码/);
  });
});

describe('readImportUrl 分派', () => {
  it('routesTiebaThreadsToTheTiebaImporter', async () => {
    const calls: Calls = { thread: [], image: [] };
    setTiebaFetcher(
      fakeFetcher(thread({ floors: [{ floor: 1, text: '分派后的正文' }] }), calls),
    );
    let pageCalls = 0;
    setUrlFetcher({
      async page() {
        pageCalls += 1;
        throw new Error('不该走到网页抓取');
      },
      async image() {
        throw new Error('不该走到网页图片抓取');
      },
    });

    const result = await readImportUrl(URL_BASE, 'text', new AbortController().signal);

    expect(pageCalls).toBe(0);
    expect(calls.thread).toEqual(['9000000001']);
    expect(result.source.blocks[0]?.markdown).toBe('分派后的正文');
    setUrlFetcher(null);
  });
});

describe('parseTiebaUrl', () => {
  it('acceptsThreadLinksAndRejectsEverythingElse', () => {
    expect(parseTiebaUrl('https://tieba.baidu.com/p/123456?pn=1').tid).toBe('123456');
    expect(parseTiebaUrl('https://www.tieba.baidu.com/p/9').url).toBe('https://tieba.baidu.com/p/9');
    expect(() => parseTiebaUrl('https://example.com/p/1')).toThrow(/tieba/);
    expect(() => parseTiebaUrl('https://tieba.baidu.com/f?kw=x')).toThrow(/帖子号/);
    expect(() => parseTiebaUrl('not a url')).toThrow(/贴吧链接/);
  });
});
describe('贴吧来源接线', () => {
  it('passesTiebaAssetsToExistingOcr', async () => {
    const calls: Calls = { thread: [], image: [] };
    setTiebaFetcher(
      fakeFetcher(
        thread({
          floors: [
            { floor: 1, text: '图文楼', images: [{ url: 'https://tiebapic.baidu.com/a.png' }] },
          ],
        }),
        calls,
      ),
    );

    const result = await readTiebaImport(URL_BASE, 'ocr', new AbortController().signal);

    expect(result.assets).toHaveLength(1);
    expect(result.assets[0]?.id).toBe('tieba-image-1');
    expect(result.source.blocks[0]?.imageIds).toEqual(['tieba-image-1']);
    expect(result.source.coverId).toBe('tieba-image-1');
  });

  it('requiresPartialImportConfirmation', async () => {
    const calls: Calls = { thread: [], image: [] };
    setTiebaFetcher(
      fakeFetcher(
        thread({
          totalPages: 5,
          crawledPages: 3,
          floors: [{ floor: 1, text: '只抓到一部分的正文' }],
        }),
        calls,
      ),
    );

    const result = await readTiebaImport(URL_BASE, 'text', new AbortController().signal);

    expect(result.needsConfirmation).toBeDefined();
    expect(result.needsConfirmation).toContain('第 4、5 页');

    const full = await readTiebaImport(URL_BASE, 'text', new AbortController().signal);
    expect(full.needsConfirmation).toBeDefined();
  });

  it('passesOnlyVerifiedOnlineOpFloors', () => {
    const filter = onlineOpFilter(
      thread({
        authorId: 'op-1',
        floors: [
          { floor: 1, text: '楼主一楼', authorId: 'op-1' },
          { floor: 2, text: '路人插话', authorId: 'other-9' },
          { floor: 3, text: '身份未知的楼' },
          { floor: 4, text: '', images: [{ url: 'https://tiebapic.baidu.com/b.png' }] },
        ],
      }),
    );

    expect(filter.floors.map((floor) => floor.floor)).toEqual([1]);
    expect(filter.dropped).toEqual([2]);
    expect(filter.unverified).toEqual([3, 4]);

    const warnings = onlineIdentityWarnings(filter).join('\n');
    expect(warnings).toContain('无法核对是否楼主，已跳过');
    expect(warnings).toContain('第 3、4 楼');
    expect(warnings).toContain('作者不是楼主，已剔除');
  });
});
