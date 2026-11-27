import type { CSSProperties } from 'react';

/** 首屏依次淡入的最大条目数，超出的条目不再逐项延迟，避免长列表越滚越慢。 */
export const STAGGER_LIMIT = 12;

/** 列表项的下标延迟；前 12 项按序号错开 16ms，之后直接用最终样式。 */
export function staggerStyle(index: number): CSSProperties {
  return index < STAGGER_LIMIT ? ({ '--i': index } as CSSProperties) : { animation: 'none' };
}
