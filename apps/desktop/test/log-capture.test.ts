import { createLogger } from '@tpr/core';
import { createMemoryPlatform } from '@tpr/platform/memory';
import { describe, expect, it, vi } from 'vitest';
import { installGlobalLogCapture } from '../src/logging/log-capture.js';

describe('installGlobalLogCapture', () => {
  it('记录启动信息并转发 console.warn / console.error，卸载后恢复原函数', () => {
    const platform = createMemoryPlatform();
    const logger = createLogger(platform, { flushDelayMs: 0 });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const dispose = installGlobalLogCapture(logger, {
        appVersion: '0.3.0',
        platformKind: 'memory',
      });

      console.warn('测试警告', { code: 'W1' });
      console.error('测试错误', new Error('boom'));

      const entries = logger.getRecent(10);
      expect(entries.some((e) => e.scope === 'boot' && e.message.includes('0.3.0'))).toBe(true);
      expect(entries.some((e) => e.scope === 'console' && e.level === 'warn')).toBe(true);
      expect(
        entries.some(
          (e) =>
            e.scope === 'console' &&
            e.level === 'error' &&
            e.message === '测试错误' &&
            (e.detail?.includes('boom') ?? false),
        ),
      ).toBe(true);

      const countBeforeDispose = logger.getStats().sessionCount;
      dispose();
      console.error('卸载后不应被记录');
      expect(logger.getStats().sessionCount).toBe(countBeforeDispose);
    } finally {
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});
