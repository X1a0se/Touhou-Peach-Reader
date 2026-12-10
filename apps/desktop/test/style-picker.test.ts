import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StylePicker } from '../src/components/StylePicker.js';

describe('界面风格选择', () => {
  const html = renderToStaticMarkup(
    createElement(StylePicker, {
      value: 'night',
      palette: 'ink',
      dark: true,
      onChange: () => undefined,
    }),
  );

  it('三个选项，按纸本、极简、夜色排列', () => {
    expect(html).toContain('role="radiogroup"');
    const order = ['纸本书斋', '极简现代', '幻想夜色'].map((t) => html.indexOf(t));
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('只有当前值被选中，三张预览都带当前配色', () => {
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(html).toMatch(
      /aria-checked="true"[^>]*data-style="night"|data-style="night"[^>]*aria-checked="true"/,
    );
    expect(html.match(/data-palette="ink"/g)).toHaveLength(3);
  });
});
