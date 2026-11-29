import { describe, expect, it } from 'vitest';
import { readTiebaBundle } from '../src/editor/import-tieba-bundle.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const TID = '9000000001';
const WIN_IMGS = 'C:\\Users\\someone\\imgs\\';

function threadFile(data: unknown): File {
  return new File([JSON.stringify(data, null, 2)], 'thread.json', { type: 'application/json' });
}

function imageFile(name: string): File {
  return new File([PNG as unknown as BlobPart], name, { type: 'image/png' });
}

function signal(): AbortSignal {
  return new AbortController().signal;
}

function capture(floors: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tid: TID,
    url: 'https://tieba.baidu.com/p/' + TID,
    title: '去身份化的样本贴',
    authorName: '楼主',
    authorId: 'op-1',
    totalPages: 3,
    crawledPages: 3,
    crawledAt: '2026-11-01T00:00:00.000Z',
    stats: { opFloors: floors.length, chars: 0, images: 0, imagesOk: 0 },
    floors,
    ...extra,
  };
}

describe('readTiebaBundle', () => {
  it('acceptsSkillThreadJson', async () => {
    const files = [imageFile('f0001_1.jpg'), imageFile('f0002_1.jpg')];
    const json = capture([
      {
        floor: 1,
        time: '2026-11-01 10:00',
        text: '第一楼正文',
        images: [
          { url: 'https://tiebapic.baidu.com/f0001_1.jpg', long: false, size: '', local: WIN_IMGS + 'f0001_1.jpg' },
        ],
      },
      {
        floor: 2,
        time: '',
        text: '第二楼正文',
        images: [
          { url: 'https://tiebapic.baidu.com/f0002_1.jpg', long: true, size: '', local: WIN_IMGS + 'f0002_1.jpg' },
        ],
      },
    ]);

    const result = await readTiebaBundle(threadFile(json), files, 'text', signal());

    expect(result.source.title).toBe('去身份化的样本贴');
    expect(result.source.authorName).toBe('楼主');
    expect(result.source.url).toBe('https://tieba.baidu.com/p/' + TID);
    expect(result.source.blocks.map((block) => block.id)).toEqual(['tieba-floor-1', 'tieba-floor-2']);
    expect(result.source.blocks.map((block) => block.markdown)).toEqual(['第一楼正文', '第二楼正文']);
    expect(result.source.blocks.flatMap((block) => block.imageIds)).toEqual(['tieba-image-1', 'tieba-image-2']);
    expect(result.assets.map((asset) => asset.id)).toEqual(['tieba-image-1', 'tieba-image-2']);
    expect(result.assets[0]?.file).toBe(files[0]);
    expect(result.source.coverId).toBe('tieba-image-1');

    const ocr = await readTiebaBundle(threadFile(json), files, 'ocr', signal());
    expect(ocr.assets).toHaveLength(2);
  });

  it('reportsExactMissingPage', async () => {
    const json = capture(
      [
        { floor: 1, text: '第一页的楼' },
        { floor: 3, text: '第三页的楼' },
      ],
      { totalPages: 5, crawledPages: 2, capturedPages: [1, 3] },
    );
    const result = await readTiebaBundle(threadFile(json), [], 'text', signal());
    const warnings = result.source.warnings.join('\n');
    expect(warnings).toContain('共 5 页');
    expect(warnings).toContain('缺少第 2、4、5 页');

    const legacy = capture(
      [
        { floor: 1, text: '第一页的楼' },
        { floor: 3, text: '第三页的楼' },
      ],
      { totalPages: 5, crawledPages: 2 },
    );
    const older = await readTiebaBundle(threadFile(legacy), [], 'text', signal());
    const olderWarnings = older.source.warnings.join('\n');
    expect(olderWarnings).toContain('没有记录页码');
    expect(olderWarnings).not.toContain('缺少第');
  });

  it('reportsUnknownAuthorAndAmbiguousImage', async () => {
    const old = capture(
      [
        {
          floor: 1,
          text: '旧归档第一楼',
          images: [
            { url: 'https://tiebapic.baidu.com/f0001_1.jpg', local: WIN_IMGS + 'f0001_1.jpg' },
          ],
        },
        { floor: 2, text: '旧归档第二楼' },
      ],
      { authorId: null, authorName: '' },
    );
    const ambiguous = [imageFile('f0001_1.jpg'), imageFile('f0001_1.jpg')];
    const result = await readTiebaBundle(threadFile(old), ambiguous, 'text', signal());
    const warnings = result.source.warnings.join('\n');
    expect(warnings).toContain('楼主筛选来自采集文件');
    expect(warnings).toContain('没有识别出作者');
    expect(warnings).toContain('同名');
    expect(result.assets).toHaveLength(0);
    expect(result.source.blocks.map((block) => block.id)).toEqual(['tieba-floor-1', 'tieba-floor-2']);

    const mixed = capture([
      { floor: 1, text: '楼主正文' },
      { floor: 2, text: '路人插话', authorId: 'other-9' },
    ]);
    const kept = await readTiebaBundle(threadFile(mixed), [], 'text', signal());
    expect(kept.source.blocks.map((block) => block.id)).toEqual(['tieba-floor-1']);
    expect(kept.source.warnings.join('\n')).toContain('已剔除');
  });

  it('ignoresMachineLocalPaths', async () => {
    const json = capture([
      {
        floor: 1,
        text: '跨机器路径',
        images: [
          { url: 'https://tiebapic.baidu.com/f0001_1.jpg', local: '/home/someone/tpr-import/9000000002/imgs/f0001_1.jpg' },
          { url: 'https://tiebapic.baidu.com/f0009_1.jpg', local: 'D:\\Other Machine\\imgs\\f0009_1.jpg' },
        ],
      },
    ]);
    const result = await readTiebaBundle(threadFile(json), [imageFile('f0001_1.jpg')], 'text', signal());

    expect(result.assets.map((asset) => asset.file.name)).toEqual(['f0001_1.jpg']);
    expect(result.source.blocks[0]?.imageIds).toEqual(['tieba-image-1']);
    const warnings = result.source.warnings.join('\n');
    expect(warnings).toContain('f0009_1.jpg');
    expect(warnings).not.toContain('Other Machine');
    expect(warnings).not.toContain('/home/someone');
  });

  it('rejectsBrokenCaptureFiles', async () => {
    await expect(
      readTiebaBundle(new File(['not json'], 'thread.json'), [], 'text', signal()),
    ).rejects.toThrow(/采集文件/);
    await expect(readTiebaBundle(threadFile(capture([])), [], 'text', signal())).rejects.toThrow(/楼层/);
  });
});
