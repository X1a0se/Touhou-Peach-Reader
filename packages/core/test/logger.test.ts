import { createMemoryPlatform } from '@tpr/platform/memory';
import { describe, expect, it } from 'vitest';
import {
  CURRENT_LOG_FILE,
  createLogger,
  formatLogDetail,
  formatLogFileName,
  LOG_DIR_NAME,
  PREVIOUS_LOG_FILE,
  RUST_PANIC_LOG_FILE,
} from '../src/logger.js';

describe('createLogger（诊断日志服务）', () => {
  it('记录各级别日志、维护统计并可订阅变化', () => {
    const platform = createMemoryPlatform();
    const fixed = new Date('2026-12-15T08:00:00.000Z');
    const logger = createLogger(platform, { flushDelayMs: 0, now: () => fixed });

    let notifications = 0;
    const unsubscribe = logger.subscribe(() => {
      notifications += 1;
    });

    logger.info('boot', '应用启动');
    logger.warn('settings', '配置字段已过期');
    logger.error('ipc', '读取失败', new Error('ENOENT: 找不到文件'));

    unsubscribe();
    logger.debug('ui', '取消订阅后的日志');

    expect(notifications).toBe(3);
    const stats = logger.getStats();
    expect(stats.sessionCount).toBe(4);
    expect(stats.warnCount).toBe(1);
    expect(stats.errorCount).toBe(1);

    const recent = logger.getRecent(2);
    expect(recent).toHaveLength(2);
    expect(recent[0]?.scope).toBe('ipc');
    expect(recent[0]?.detail).toContain('ENOENT: 找不到文件');
    expect(recent[1]?.scope).toBe('ui');
  });

  it('支持持久化到磁盘并在新会话 init 时保留历史日志', async () => {
    const platform = createMemoryPlatform();
    const first = createLogger(platform, { flushDelayMs: 0 });
    await first.init();
    first.info('boot', '第一次启动');
    first.error('router', '页面崩溃');
    await first.flush();

    const second = createLogger(platform, { flushDelayMs: 0 });
    // 在 init 完成前先写一条启动日志，确保不会丢失
    second.info('boot', '第二次启动前序日志');
    await second.init();
    second.info('boot', '第二次启动完成');
    await second.flush();

    const report = await second.formatExportReport({
      appName: '东方桃图吧大书库',
      appVersion: '0.3.0',
      platformKind: 'memory',
      runMode: 'portable',
      database: {
        loaded: true,
        name: '测试书库',
        databaseId: 'db_test',
        schemaVersion: 2,
        version: 'v1.0.0',
        articles: 10,
        series: 2,
        tags: 5,
      },
    });

    expect(report).toContain('=== 东方桃图吧大书库 诊断日志 ===');
    expect(report).toContain('当前数据库: 测试书库 (id=db_test, schema=2, pkg=v1.0.0)');
    expect(report).toContain('第一次启动');
    expect(report).toContain('页面崩溃');
    expect(report).toContain('第二次启动前序日志');
    expect(report).toContain('第二次启动完成');
  });

  it('超过 maxFileBytes 时自动轮转 current.log → previous.log', async () => {
    const platform = createMemoryPlatform();
    const logger = createLogger(platform, { flushDelayMs: 0, maxFileBytes: 180 });
    await logger.init();

    logger.info('test', '第一段较长日志内容_AAAAAAAAAAAAAAAAAAAA');
    logger.info('test', '第二段较长日志内容_BBBBBBBBBBBBBBBBBBBB');
    logger.info('test', '第三段较长日志内容_CCCCCCCCCCCCCCCCCCCC');
    await logger.flush();

    const logDir = platform.paths.join(platform.paths.dataDir, LOG_DIR_NAME);
    const prevPath = platform.paths.join(logDir, PREVIOUS_LOG_FILE);
    const currPath = platform.paths.join(logDir, CURRENT_LOG_FILE);

    expect(await platform.fs.exists(prevPath)).toBe(true);
    expect(await platform.fs.exists(currPath)).toBe(true);
    expect(logger.getStats().hasPreviousFile).toBe(true);

    const report = await logger.formatExportReport({
      appName: '东方桃图吧大书库',
      appVersion: '0.3.0',
      platformKind: 'memory',
    });
    expect(report).toContain('=== 历史轮转日志 (previous.log) ===');
    expect(report).toContain('第一段较长日志内容');
  });

  it('导出时自动附带 rust-panic.log，clear 会清空内存与全部日志文件', async () => {
    const platform = createMemoryPlatform();
    const logDir = platform.paths.join(platform.paths.dataDir, LOG_DIR_NAME);
    const panicPath = platform.paths.join(logDir, RUST_PANIC_LOG_FILE);
    await platform.fs.mkdir(logDir);
    await platform.fs.writeText(panicPath, '[2026-12-15] panic at src/lib.rs:42\n');

    const logger = createLogger(platform, { flushDelayMs: 0 });
    await logger.init();
    logger.error('app', '触发测试错误');
    await logger.flush();

    const report = await logger.formatExportReport({
      appName: '东方桃图吧大书库',
      appVersion: '0.3.0',
      platformKind: 'tauri',
    });
    expect(report).toContain('=== Rust 崩溃记录 (rust-panic.log) ===');
    expect(report).toContain('panic at src/lib.rs:42');

    await logger.clear();
    expect(logger.getStats().sessionCount).toBe(0);
    expect(logger.getRecent()).toEqual([]);
    expect(await platform.fs.exists(panicPath)).toBe(false);
    expect(await platform.fs.exists(platform.paths.join(logDir, CURRENT_LOG_FILE))).toBe(false);
  });

  it('formatLogDetail 截断超长文本，formatLogFileName 生成标准文件名', () => {
    const huge = 'x'.repeat(5000);
    const formatted = formatLogDetail(huge);
    expect(formatted).toBeDefined();
    expect(formatted?.length).toBeLessThan(4100);
    expect(formatted).toContain('truncated');

    const name = formatLogFileName(new Date(2026, 11, 15, 9, 5, 7));
    expect(name).toBe('tpr-log-20261215-090507.log');
  });
});
