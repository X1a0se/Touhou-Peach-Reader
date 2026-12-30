import { PlatformError } from '@tpr/platform';
import { createMemoryPlatform } from '@tpr/platform/memory';
import { describe, expect, it } from 'vitest';
import {
  cleanupStaleArtifacts,
  DB_LAYOUT,
  migrateUserData,
  userPath,
} from '../src/db/workspace.js';
import {
  buildCandidateUrls,
  createGitHubService,
  isAppVersionBelow,
  isNewerDatabaseVersion,
  normalizeMirrorPrefix,
  parseUtcDatabaseVersion,
} from '../src/github/index.js';
import {
  DEFAULT_APP_MANIFEST_URL,
  DEFAULT_DATABASE_SOURCE,
  DEFAULT_DB_MANIFEST_URL,
  REPOSITORY_URL,
} from '../src/repo.js';

const SAMPLE_SHA = 'a'.repeat(64);
const OTHER_SHA = 'b'.repeat(64);

const DB_MANIFEST = {
  schemaVersion: 1,
  databaseId: 'touhou-peach-main',
  name: '东方桃图吧大书库',
  version: '2026-12-30T123600Z',
  tag: 'db-20261230-123600',
  publishedAt: '2026-12-30T12:36:00.000Z',
  minAppVersion: '0.4.0',
  asset: {
    name: 'TouhouPeachReader-DB-20261230-123600.tpr',
    url: 'https://github.com/X1a0se/Touhou-Peach-Reader/releases/download/db-20261230-123600/TouhouPeachReader-DB-20261230-123600.tpr',
    size: 4096,
    sha256: SAMPLE_SHA,
  },
};

const APP_MANIFEST = {
  schemaVersion: 1,
  version: '0.4.0',
  tag: 'v0.4.0',
  publishedAt: '2026-12-30T12:36:00.000Z',
  releaseUrl: 'https://github.com/X1a0se/Touhou-Peach-Reader/releases/tag/v0.4.0',
  notes: '- 双轨发布\n- 应用内更新',
  assets: {
    setup: {
      name: 'TouhouPeachReader-0.4.0-x64-setup.exe',
      url: 'https://github.com/X1a0se/Touhou-Peach-Reader/releases/download/v0.4.0/TouhouPeachReader-0.4.0-x64-setup.exe',
      size: 10000,
      sha256: SAMPLE_SHA,
    },
    portable: {
      name: 'TouhouPeachReader-0.4.0-portable.exe',
      url: 'https://github.com/X1a0se/Touhou-Peach-Reader/releases/download/v0.4.0/TouhouPeachReader-0.4.0-portable.exe',
      size: 9000,
      sha256: OTHER_SHA,
    },
  },
};

describe('updater-mechanism: 双轨静态清单、镜像回退与版本/SHA 校验', () => {
  it('UTC 版本解析与 SHA-256 指纹判定（同版本原地换包可感知、同指纹去重）', () => {
    expect(parseUtcDatabaseVersion('2026-12-30T123600Z')).not.toBeNull();
    expect(parseUtcDatabaseVersion('db-20261230-123600')).toBe(
      parseUtcDatabaseVersion('2026-12-30T123600Z'),
    );

    // 新 UTC 格式比旧本机时间戳格式更新
    expect(isNewerDatabaseVersion('书库-2026-12-30-235959', '2026-12-30T123600Z')).toBe(true);
    // SHA-256 相同直接判为最新
    expect(
      isNewerDatabaseVersion('2026-12-30T123600Z', {
        version: '2026-12-31T000000Z',
        localSha256: SAMPLE_SHA,
        remoteSha256: SAMPLE_SHA,
      }),
    ).toBe(false);
    // 版本号相同但 SHA-256 不同（原地换包）应提示有更新
    expect(
      isNewerDatabaseVersion('2026-12-30T123600Z', {
        version: '2026-12-30T123600Z',
        localSha256: SAMPLE_SHA,
        remoteSha256: OTHER_SHA,
      }),
    ).toBe(true);

    expect(isAppVersionBelow('0.3.7', '0.4.0')).toBe(true);
    expect(isAppVersionBelow('0.4.0', '0.4.0')).toBe(false);
    expect(isAppVersionBelow('0.4.1', '0.4.0')).toBe(false);
  });

  it('镜像前缀规范化与自动回退候选列表', () => {
    expect(normalizeMirrorPrefix('https://mirror.example.com///')).toBe(
      'https://mirror.example.com',
    );
    expect(normalizeMirrorPrefix('http://insecure.example.com')).toBe('');
    const candidates = buildCandidateUrls(DEFAULT_DB_MANIFEST_URL, 'https://mirror.example.com');
    expect(candidates).toHaveLength(2);
    expect(candidates[0]?.url).toBe(`https://mirror.example.com/${DEFAULT_DB_MANIFEST_URL}`);
    expect(candidates[0]?.allowCustomHttps).toBe(true);
    expect(candidates[1]?.url).toBe(DEFAULT_DB_MANIFEST_URL);
    expect(candidates[1]?.allowCustomHttps).toBe(false);
  });

  it('官方源优先读 updates/db.json，镜像失败时自动回退直连，并携带 minAppVersion/sha256', async () => {
    const requested: string[] = [];
    const platform = createMemoryPlatform({
      dataDir: '/app',
      network: {
        fetchJson: async <T>(url: string) => {
          requested.push(url);
          if (url.startsWith('https://mirror.example.com/')) {
            throw new PlatformError('EIO', 'mirror timeout');
          }
          if (url === DEFAULT_DB_MANIFEST_URL) return DB_MANIFEST as T;
          throw new Error(`unexpected url: ${url}`);
        },
      },
    });
    const github = createGitHubService(platform);
    const check = await github.checkUpdate(DEFAULT_DATABASE_SOURCE, '2026-12-29T000000Z', {
      currentAppVersion: '0.3.7',
      mirrorUrl: 'https://mirror.example.com',
    });
    expect(requested).toEqual([
      `https://mirror.example.com/${DEFAULT_DB_MANIFEST_URL}`,
      DEFAULT_DB_MANIFEST_URL,
    ]);
    expect(check.upToDate).toBe(false);
    expect(check.sha256).toBe(SAMPLE_SHA);
    expect(check.databaseId).toBe('touhou-peach-main');
    expect(check.minAppVersion).toBe('0.4.0');
    expect(check.requiresAppUpdate).toBe(true);
  });

  it('官方程序更新优先读 updates/app.json，并支持 downloadToFile 与取消', async () => {
    const cancelled: string[] = [];
    const downloadedUrls: string[] = [];
    const platform = createMemoryPlatform({
      dataDir: '/app',
      network: {
        fetchJson: async <T>(url: string) => {
          if (url === DEFAULT_APP_MANIFEST_URL) return APP_MANIFEST as T;
          throw new Error(`unexpected url: ${url}`);
        },
        downloadToFile: async (url, destPath, opts) => {
          downloadedUrls.push(url);
          if (opts?.allowCustomHttps) {
            throw new PlatformError('EIO', 'mirror failed');
          }
          return { path: destPath, size: 10000, sha256: opts?.expectedSha256 ?? SAMPLE_SHA };
        },
        cancelDownload: async (id) => {
          cancelled.push(id);
          return true;
        },
      },
    });
    const github = createGitHubService(platform);
    const check = await github.checkAppUpdate(REPOSITORY_URL, '0.3.7');
    expect(check.upToDate).toBe(false);
    expect(check.latest).toBe('0.4.0');
    expect(check.notes).toContain('双轨发布');
    expect(check.setup?.sha256).toBe(SAMPLE_SHA);
    if (!check.setup) throw new Error('expected setup asset');

    const file = await github.downloadAppAsset(check.setup, '/app/updates/setup.exe', {
      downloadId: 'dl-1',
      mirrorUrl: 'https://mirror.example.com',
    });
    expect(downloadedUrls).toEqual([
      `https://mirror.example.com/${APP_MANIFEST.assets.setup.url}`,
      APP_MANIFEST.assets.setup.url,
    ]);
    expect(file.path).toBe('/app/updates/setup.exe');
    expect(file.sha256).toBe(SAMPLE_SHA);

    expect(await github.cancelDownload('dl-1')).toBe(true);
    expect(cancelled).toEqual(['dl-1']);
  });
});

describe('workspace: databaseId 迁移与启动残留清理', () => {
  it('migrateUserData 复制旧库个人数据到新 databaseId 且保留旧文件', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const oldPath = userPath(platform, 'old-db');
    await platform.fs.mkdir(platform.paths.dirname(oldPath));
    await platform.fs.writeText(oldPath, JSON.stringify({ favorites: ['a1'] }));

    const migrated = await migrateUserData(platform, 'old-db', 'new-db');
    expect(migrated).toBe(true);
    expect(await platform.fs.exists(oldPath)).toBe(true);
    expect(await platform.fs.readText(userPath(platform, 'new-db'))).toContain('"a1"');
  });

  it('cleanupStaleArtifacts 仅清理过期残留，保留刚创建的活动目录', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const staleImport = platform.paths.join('/app', DB_LAYOUT.importsDir, 'old.tpr');
    const staleUpdate = platform.paths.join('/app', DB_LAYOUT.updatesDir, 'old.exe');
    const staleBak = platform.paths.join('/app', DB_LAYOUT.workspaceDir, 'db1.bak-123');
    const activeWorkspace = platform.paths.join('/app', DB_LAYOUT.workspaceDir, 'db1');

    await platform.fs.mkdir(platform.paths.dirname(staleImport));
    await platform.fs.writeText(staleImport, 'x');
    await platform.fs.mkdir(platform.paths.dirname(staleUpdate));
    await platform.fs.writeText(staleUpdate, 'y');
    await platform.fs.writeText(platform.paths.join(staleBak, 'database.sqlite'), 'old-db');
    await platform.fs.writeText(platform.paths.join(activeWorkspace, 'database.sqlite'), 'live-db');

    const nowMs = Date.now() + 2 * 60 * 60 * 1000;
    const summary = await cleanupStaleArtifacts(platform, { maxAgeMs: 60 * 60 * 1000, nowMs });
    expect(summary).toEqual({ removedImports: 1, removedUpdates: 1, removedBackups: 1 });
    expect(await platform.fs.exists(staleImport)).toBe(false);
    expect(await platform.fs.exists(staleUpdate)).toBe(false);
    expect(await platform.fs.exists(staleBak)).toBe(false);
    expect(await platform.fs.exists(activeWorkspace)).toBe(true);
  });
});
