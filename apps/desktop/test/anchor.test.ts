import { describe, expect, it } from 'vitest';
import { placeCard } from '../src/onboarding/anchor.js';

const viewport = { width: 1200, height: 800 };
const card = { width: 320, height: 180 };

describe('引导卡片定位', () => {
  it('没有锚点时居中', () => {
    expect(placeCard(null, viewport, card)).toEqual({
      highlight: null,
      card: { top: 310, left: 440 },
      centered: true,
    });
  });

  it('锚点宽或高为 0（被隐藏）时按没有锚点处理', () => {
    expect(placeCard({ top: 0, left: 0, width: 0, height: 0 }, viewport, card).centered).toBe(true);
  });

  it('侧边栏条目：卡片在锚点右侧 12px，高亮框外扩 4px', () => {
    const p = placeCard({ top: 200, left: 8, width: 200, height: 36 }, viewport, card);
    expect(p.highlight).toEqual({ top: 196, left: 4, width: 208, height: 44 });
    expect(p.card).toEqual({ top: 200, left: 220 });
  });

  it('靠近底部时卡片上移，不超出视口', () => {
    const p = placeCard({ top: 760, left: 8, width: 200, height: 36 }, viewport, card);
    expect(p.card.top + card.height).toBeLessThanOrEqual(viewport.height - 12);
  });

  it('右侧放不下时放到锚点下方', () => {
    const p = placeCard({ top: 100, left: 1000, width: 180, height: 36 }, viewport, card);
    expect(p.card.top).toBe(100 + 36 + 12);
    expect(p.card.left + card.width).toBeLessThanOrEqual(viewport.width - 12);
  });
});
