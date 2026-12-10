import type { DBSnapshot } from '@tpr/core';
import type { Platform } from '@tpr/platform';
import type { KeyboardEvent, MouseEvent } from 'react';
import { imageSource } from '../../lib/images.js';

export function formatCreators(
  snapshot: DBSnapshot,
  authorIds: readonly string[],
  translatorIds: readonly string[] = [],
): string {
  const authors = authorIds
    .map((id) => snapshot.maps.authors.get(id)?.canonicalName)
    .filter((name): name is string => Boolean(name));
  const translators = translatorIds
    .map((id) => snapshot.maps.authors.get(id)?.canonicalName)
    .filter((name): name is string => Boolean(name));

  const parts: string[] = [];
  if (authors.length > 0) parts.push(`作者：${authors.join(' / ')}`);
  if (translators.length > 0) parts.push(`译者：${translators.join(' / ')}`);
  return parts.join(' · ');
}

export function firstAuthorName(snapshot: DBSnapshot, authorIds: readonly string[]): string {
  for (const id of authorIds) {
    const name = snapshot.maps.authors.get(id)?.canonicalName;
    if (name) return name;
  }
  return '';
}

export function resolveCoverUrl(
  platform: Platform,
  databaseDir: string | undefined,
  snapshot: DBSnapshot,
  imageId: string | undefined,
): string | null {
  if (!imageId || !databaseDir) return null;
  const image = snapshot.maps.images.get(imageId);
  if (!image) return null;
  return imageSource(platform, databaseDir, image);
}

/** 整卡点击防误触（DESIGN.md §4.2）：忽略内部交互元素与文本划选 */
export function shouldTriggerCardClick(event: MouseEvent<HTMLElement>): boolean {
  const target = event.target as HTMLElement | null;
  if (target?.closest('a, button, input, select, textarea')) return false;
  const selection = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
  if (selection && selection.length > 0) return false;
  return true;
}

export function handleCardKeyDown(event: KeyboardEvent<HTMLElement>, onActivate: () => void): void {
  if (event.target !== event.currentTarget) return;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    onActivate();
  }
}
