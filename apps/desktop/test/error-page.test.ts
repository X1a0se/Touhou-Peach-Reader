import { describe, expect, it } from 'vitest';
import { errorMessageOf } from '../src/pages/ErrorPage.js';

describe('路由错误页文案', () => {
  it('readsMessageFromErrorsAndThrownValues', () => {
    expect(errorMessageOf(new TypeError("Cannot read properties of null (reading 'selectionStart')"))).toBe(
      "Cannot read properties of null (reading 'selectionStart')",
    );
    expect(errorMessageOf('boom')).toBe('boom');
    expect(errorMessageOf({ status: 500 })).toBe('{"status":500}');
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(errorMessageOf(circular)).toBe('未知错误');
  });
});
