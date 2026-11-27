export interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface Placement {
  highlight: Rect | null;
  card: { top: number; left: number };
  centered: boolean;
}

const MARGIN = 12;
const SPOTLIGHT_PAD = 4;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/**
 * 引导卡片定位：没有锚点（或锚点被隐藏成 0 宽高）时居中；
 * 否则高亮框外扩 4px，卡片优先放锚点右侧，右侧放不下改放下方，最后夹进视口。
 */
export function placeCard(
  anchor: Rect | null,
  viewport: { width: number; height: number },
  card: { width: number; height: number },
): Placement {
  const centeredCard = {
    top: Math.round((viewport.height - card.height) / 2),
    left: Math.round((viewport.width - card.width) / 2),
  };
  if (!anchor || anchor.width <= 0 || anchor.height <= 0) {
    return { highlight: null, card: centeredCard, centered: true };
  }

  const maxTop = viewport.height - card.height - MARGIN;
  const maxLeft = viewport.width - card.width - MARGIN;
  const rightLeft = anchor.left + anchor.width + MARGIN;

  let top = anchor.top;
  let left = rightLeft;
  if (rightLeft > maxLeft) {
    top = anchor.top + anchor.height + MARGIN;
    left = anchor.left;
  }

  return {
    highlight: {
      top: anchor.top - SPOTLIGHT_PAD,
      left: anchor.left - SPOTLIGHT_PAD,
      width: anchor.width + SPOTLIGHT_PAD * 2,
      height: anchor.height + SPOTLIGHT_PAD * 2,
    },
    card: { top: clamp(top, MARGIN, maxTop), left: clamp(left, MARGIN, maxLeft) },
    centered: false,
  };
}
