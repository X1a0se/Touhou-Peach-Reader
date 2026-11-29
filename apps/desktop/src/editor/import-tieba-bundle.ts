/**
 * 「AI 智能导入」的贴吧采集文件来源（tieba-peach-import 技能产出的 thread.json）。
 *
 * 与直链导入共用 import-tieba.ts 的楼层筛选与来源转换，区别只在图片：
 * 采集文件记录的是抓取机器上的绝对路径，这里只取末尾文件名与用户单独选择的
 * 本地图片逐张匹配；路径本身永远不读、也不写进提示，避免泄漏和误读别处文件。
 */

import type { ImportOptions } from '@tpr/core';
import type { ImportAsset, ResolvedImport } from './import-file.js';
import {
  MAX_IMAGE_BYTES,
  MAX_TOTAL_BYTES,
  abortIfNeeded,
  buildTiebaImport,
  filterOriginalPosterFloors,
  parseTiebaThreadJson,
  type TiebaFloor,
  type TiebaFloorImage,
  type TiebaThread,
} from './import-tieba.js';

/** 采集文件里的 local 可能是任意机器的绝对路径：只取最后一段文件名。 */
export function captureImageName(local: string | null | undefined): string {
  if (typeof local !== 'string') return '';
  const parts = local.split(/[\\/]/);
  const name = parts[parts.length - 1] ?? '';
  return name.trim();
}

function finiteNumber(value: unknown): number | undefined {
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

/**
 * 缺页提示：采集文件记录了 capturedPages 时算出准确缺页；
 * 旧归档没有页码，只能说明覆盖了几页，不能推断缺哪几页。
 */
function pageWarnings(thread: TiebaThread): string[] {
  const total = finiteNumber(thread.totalPages);
  const captured = Array.isArray(thread.capturedPages)
    ? thread.capturedPages.filter((page) => Number.isFinite(page) && page > 0)
    : [];

  if (total !== undefined && captured.length > 0) {
    const covered = new Set(captured);
    const missing: string[] = [];
    for (let page = 1; page <= total; page += 1) {
      if (!covered.has(page)) missing.push(String(page));
    }
    if (missing.length === 0) return [];
    return [
      '帖子共 ' +
        String(total) +
        ' 页，采集文件覆盖第 ' +
        captured.join('、') +
        ' 页，缺少第 ' +
        missing.join('、') +
        ' 页；确认后可以只导入当前内容',
    ];
  }

  const crawled = finiteNumber(thread.crawledPages);
  if (total !== undefined && crawled !== undefined && crawled < total) {
    return [
      '采集文件覆盖 ' +
        String(crawled) +
        ' 页，但旧采集文件没有记录页码，无法判断缺哪几页（帖子共 ' +
        String(total) +
        ' 页）',
    ];
  }
  return [];
}

function joinFloors(floors: readonly number[]): string {
  return floors.map((floor) => String(floor)).join('、');
}

/**
 * 读取贴吧采集文件与用户选择的本地图片，转换成与直链导入相同的 ResolvedImport。
 *
 * 图片按 local 末尾文件名匹配；重名、缺图、超出上限都写进 warnings，
 * 由预览页让用户明确确认后才入库。
 */
export async function readTiebaBundle(
  threadFile: File,
  images: readonly File[],
  content: ImportOptions['content'],
  signal: AbortSignal,
): Promise<ResolvedImport> {
  abortIfNeeded(signal);
  const raw = await threadFile.text();
  abortIfNeeded(signal);

  const thread = parseTiebaThreadJson(raw);
  abortIfNeeded(signal);

  const filter = filterOriginalPosterFloors(thread);
  if (filter.floors.length === 0) {
    throw new Error('采集文件里没有楼主的正文楼层，请确认这是 crawl.mjs 产出的 thread.json');
  }

  const warnings: string[] = [];
  /** 有图片没进来时，预览要用户确认后才能只导入已取到的部分。 */
  let imageIssue = false;
  const warnImage = (message: string): void => {
    imageIssue = true;
    warnings.push(message);
  };
  if (!filter.hadAuthorIds) {
    warnings.push('楼主筛选来自采集文件，未逐楼核对作者');
  } else if (filter.unattributed.length > 0) {
    warnings.push(
      '有 ' +
        String(filter.unattributed.length) +
        ' 层没有记录作者 ID，无法核对是否楼主，已保留（第 ' +
        joinFloors(filter.unattributed) +
        ' 楼）',
    );
  }
  if (filter.dropped.length > 0) {
    warnings.push(
      '采集文件里有 ' +
        String(filter.dropped.length) +
        ' 个非楼主楼层，已剔除（第 ' +
        joinFloors(filter.dropped) +
        ' 楼）',
    );
  }
  const pageIssues = pageWarnings(thread);
  warnings.push(...pageIssues);

  const byName = new Map<string, File[]>();
  for (const file of images) {
    const key = captureImageName(file.name).toLowerCase();
    if (key === '') continue;
    const list = byName.get(key);
    if (list === undefined) byName.set(key, [file]);
    else list.push(file);
  }

  const hasImageRefs = filter.floors.some((floor) => (floor.images ?? []).length > 0);
  if (content === 'ocr' && hasImageRefs && images.length === 0) {
    warnImage('采集文件记录了图片，但没有选择本地图片，OCR 没有可识别的素材');
  }

  const assets: ImportAsset[] = [];
  const bound = new Map<string, string>();
  let totalBytes = 0;
  let totalWarned = false;

  const resolve = (floor: TiebaFloor, image: TiebaFloorImage): string | null => {
    const name = captureImageName(image.local);
    if (name === '') {
      warnImage(
        '第 ' +
          String(floor.floor) +
          ' 楼有图片没有记录本地文件名，无法匹配；重新抓取时不要加 --no-images',
      );
      return null;
    }
    const key = name.toLowerCase();
    const existing = bound.get(key);
    if (existing !== undefined) return existing;

    const candidates = byName.get(key) ?? [];
    if (candidates.length === 0) {
      warnImage(
        image.error === undefined
          ? '缺少图片 ' + name + '，已跳过'
          : '第 ' +
              String(floor.floor) +
              ' 楼图片 ' +
              name +
              ' 采集时没有下载成功（' +
              image.error +
              '），已跳过',
      );
      return null;
    }
    if (candidates.length > 1) {
      warnImage('有两张同名图片 ' + name + '，无法确定用哪一张，已跳过');
      return null;
    }

    const file = candidates[0]!;
    if (file.size > MAX_IMAGE_BYTES) {
      warnImage('图片 ' + name + ' 超过 20 MB，已跳过');
      return null;
    }
    if (totalBytes + file.size > MAX_TOTAL_BYTES) {
      if (!totalWarned) {
        warnings.push('图片合计超过 100 MB，后面的图片已跳过');
        totalWarned = true;
      }
      return null;
    }
    totalBytes += file.size;

    const id = 'tieba-image-' + String(assets.length + 1);
    bound.set(key, id);
    assets.push({ id, file });
    return id;
  };

  const source = buildTiebaImport({
    thread,
    floors: filter.floors,
    assets,
    resolve,
    warnings,
  });
  abortIfNeeded(signal);
  return { source, assets };
}
