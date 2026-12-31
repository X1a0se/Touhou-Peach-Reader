/**
 * 从快照建搜索索引（design §11.3）。
 *
 * - 标签实体也会进索引，供「角色 / 情节」筛选；作者/译者是文章/系列的属性，不再单独建实体文档
 * - 文章正文按需从 ContentStore 读，读完只留 token，不留原文
 * - 每 `chunk` 篇让出一次事件循环，避免长任务冻结 UI
 */

import type { ContentStore } from '../db/content-store.js';
import type { DBSnapshot, IdMaps } from '../db/snapshot.js';
import { createSearchEngine, type SearchDoc, type SearchEngine } from './engine.js';
import { normalizeTagName } from './parse-query.js';
import { tokenizeZh } from './tokenize.js';

export interface BuildSearchOptions {
  content: ContentStore;
  onProgress?: (done: number, total: number) => void;
  chunk?: number;
  signal?: AbortSignal;
}

export interface BuildSearchResult {
  engine: SearchEngine;
  /** 建索引时跳过的正文（缺失/读取失败）篇数 */
  missingContent: number;
}

const VIRTUAL_LABEL: Record<string, string> = {
  'v:short': '短篇文',
  'v:series-entry': '系列文',
  'v:completed': '已完结',
  'v:ongoing': '连载中',
};

function namesAndAliases(entity: {
  canonicalName?: string | undefined;
  name?: string | undefined;
  aliases?: readonly string[] | undefined;
}): string[] {
  const primary = entity.canonicalName ?? entity.name ?? '';
  return [primary, ...(entity.aliases ?? [])].filter(Boolean);
}

function virtualLabels(tags: readonly string[]): string[] {
  return tags.map((tag) => VIRTUAL_LABEL[tag] ?? tag);
}

export async function buildSearchIndex(
  snapshot: DBSnapshot,
  opts: BuildSearchOptions,
): Promise<BuildSearchResult> {
  const { content } = opts;
  const chunk = Math.max(1, opts.chunk ?? 200);
  const engine = createSearchEngine();
  const { maps } = snapshot;

  const metaDocs: SearchDoc[] = [];

  for (const tag of snapshot.tags) {
    const names = namesAndAliases({ name: tag.name, aliases: tag.aliases });
    metaDocs.push({
      rid: `t:${tag.id}`,
      kind: 'tag',
      id: tag.id,
      updatedAt: snapshot.manifest.updatedAt,
      virtual: [],
      tagNames: [normalizeTagName(tag.name)],
      tagIds: [tag.id],
      category: tag.category,
      tokens: {
        title: tokenizeZh(tag.name),
        tags: tokenizeZh(names.join(' ')),
      },
    });
  }

  const tagNameById = (id: string): string => maps.tags.get(id)?.name ?? '';
  const personNames = (ids: readonly string[]): string[] =>
    ids.flatMap((id) => {
      const author = maps.authors.get(id);
      return author ? namesAndAliases(author) : [];
    });

  for (const series of snapshot.series) {
    const tags = [...series.characterTagIds, ...series.plotTagIds].map(tagNameById).filter(Boolean);
    const virtual = [series.status === 'completed' ? 'v:completed' : 'v:ongoing'];
    metaDocs.push({
      rid: `s:${series.id}`,
      kind: 'series',
      id: series.id,
      updatedAt: series.updatedAt,
      virtual,
      tagNames: tags.map((name) => normalizeTagName(name)),
      tagIds: [...series.characterTagIds, ...series.plotTagIds],
      authorIds: series.authorIds,
      translatorIds: series.translatorIds,
      tokens: {
        title: tokenizeZh(series.title),
        summary: tokenizeZh(series.summary ?? ''),
        people: tokenizeZh(
          [...personNames(series.authorIds), ...personNames(series.translatorIds)].join(' '),
        ),
        tags: tokenizeZh([...tags, ...virtualLabels(virtual)].join(' ')),
      },
    });
  }

  if (metaDocs.length > 0) engine.add(metaDocs);

  const total = snapshot.articles.length;
  let done = 0;
  let missingContent = 0;
  // 按 ~12ms 时间片把分词与写入索引切开，避免单次批处理 200 篇长文阻塞 UI 渲染帧。
  const SLICE_BUDGET_MS = 12;
  const yieldToMain = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  for (let offset = 0; offset < total; offset += chunk) {
    if (opts.signal?.aborted) break;

    const batch = snapshot.articles.slice(offset, offset + chunk);
    const bodies = await content.readMany(batch.map((article) => article.id));
    if (opts.signal?.aborted) break;

    let sliceDocs: SearchDoc[] = [];
    let sliceStart = performance.now();
    for (let i = 0; i < batch.length; i++) {
      if (opts.signal?.aborted) break;
      const article = batch[i];
      if (!article) continue;
      const body = bodies.get(article.id);
      if (body === undefined) missingContent += 1;

      const tags = [...article.characterTagIds, ...article.plotTagIds]
        .map(tagNameById)
        .filter(Boolean);
      const virtual: string[] = [article.type === 'short' ? 'v:short' : 'v:series-entry'];

      sliceDocs.push({
        rid: `a:${article.id}`,
        kind: 'article',
        id: article.id,
        updatedAt: article.updatedAt,
        virtual,
        tagNames: tags.map((name) => normalizeTagName(name)),
        tagIds: [...article.characterTagIds, ...article.plotTagIds],
        authorIds: article.authorIds,
        translatorIds: article.translatorIds,
        tokens: {
          title: tokenizeZh(article.title),
          summary: tokenizeZh(article.summary ?? ''),
          body: tokenizeZh(body ?? ''),
          people: tokenizeZh(
            [...personNames(article.authorIds), ...personNames(article.translatorIds)].join(' '),
          ),
          tags: tokenizeZh([...tags, ...virtualLabels(virtual)].join(' ')),
        },
      });

      if (i + 1 < batch.length && performance.now() - sliceStart >= SLICE_BUDGET_MS) {
        engine.add(sliceDocs);
        sliceDocs = [];
        await yieldToMain();
        if (opts.signal?.aborted) break;
        sliceStart = performance.now();
      }
    }

    if (opts.signal?.aborted) break;
    if (sliceDocs.length > 0) engine.add(sliceDocs);
    done += batch.length;
    opts.onProgress?.(done, total);
    if (done < total) {
      await yieldToMain();
    }
  }

  if (total === 0) opts.onProgress?.(0, 0);
  return { engine, missingContent };
}

/** 从快照里按 rid 找回实体，供结果页展示（design §11.7） */
export function resolveHit(
  snapshot: DBSnapshot,
  kind: string,
  id: string,
): ArticleLike | undefined {
  const maps: IdMaps = snapshot.maps;
  if (kind === 'article') return maps.articles.get(id);
  if (kind === 'series') return maps.series.get(id);
  if (kind === 'tag') return maps.tags.get(id);
  return undefined;
}

export type ArticleLike =
  | DBSnapshot['articles'][number]
  | DBSnapshot['series'][number]
  | DBSnapshot['tags'][number];
