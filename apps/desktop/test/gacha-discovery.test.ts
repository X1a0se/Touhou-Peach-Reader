import { describe, expect, it } from 'vitest';
import { buildGachaPoolSignature } from '../src/components/home/GachaDiscoveryStage.js';

describe('buildGachaPoolSignature', () => {
  const base = {
    databaseId: 'db-main',
    poolFilter: 'all' as const,
    readingFilter: 'all' as const,
    showR18: false,
    displayMode: 'placeholder',
    articleIds: ['a1', 'a2', 'a3'],
  };

  it('相同卡池与筛选条件（即便重新构造数组）生成一致签名，避免误重置十连结果', () => {
    const first = buildGachaPoolSignature(base);
    const second = buildGachaPoolSignature({
      ...base,
      articleIds: [...base.articleIds],
    });
    expect(second).toBe(first);
  });

  it('切换数据库、筛选条件、R18 开关、屏蔽模式或卡池文章集合时签名变化', () => {
    const baseline = buildGachaPoolSignature(base);
    expect(buildGachaPoolSignature({ ...base, databaseId: 'db-other' })).not.toBe(baseline);
    expect(buildGachaPoolSignature({ ...base, poolFilter: 'oneshot' })).not.toBe(baseline);
    expect(buildGachaPoolSignature({ ...base, readingFilter: 'unread' })).not.toBe(baseline);
    expect(buildGachaPoolSignature({ ...base, showR18: true })).not.toBe(baseline);
    expect(buildGachaPoolSignature({ ...base, displayMode: 'hide' })).not.toBe(baseline);
    expect(buildGachaPoolSignature({ ...base, articleIds: ['a1', 'a2'] })).not.toBe(baseline);
  });
});
