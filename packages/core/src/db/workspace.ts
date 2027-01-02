import { type Platform, PlatformError } from '@tpr/platform';
import { type DbIo, LAYOUT } from './layout.js';

export const DB_LAYOUT = {
  workspaceDir: 'workspace',
  importsDir: 'imports',
  exportsDir: 'exports',
  updatesDir: 'updates',
  userDir: 'user',
  activeFile: 'active.json',
} as const;

export function ioFor(platform: Platform): DbIo {
  return { fs: platform.fs, join: (...parts: string[]) => platform.paths.join(...parts) };
}

export interface ActivePointer {
  databaseId: string;
  openedAt: string;
}

export function activePath(platform: Platform): string {
  return platform.paths.join(platform.paths.dataDir, DB_LAYOUT.activeFile);
}

export function userPath(platform: Platform, databaseId: string): string {
  return platform.paths.join(platform.paths.dataDir, DB_LAYOUT.userDir, `${databaseId}.json`);
}

export function workspacePath(platform: Platform, databaseId: string): string {
  return platform.paths.join(platform.paths.dataDir, DB_LAYOUT.workspaceDir, databaseId);
}

export async function readActive(platform: Platform): Promise<ActivePointer | null> {
  const path = activePath(platform);
  if (!(await platform.fs.exists(path))) return null;
  try {
    const value = JSON.parse(await platform.fs.readText(path)) as Partial<ActivePointer>;
    if (typeof value.databaseId !== 'string' || value.databaseId.length === 0) return null;
    return {
      databaseId: value.databaseId,
      openedAt: typeof value.openedAt === 'string' ? value.openedAt : '',
    };
  } catch {
    return null;
  }
}

export async function writeActive(platform: Platform, databaseId: string): Promise<void> {
  const path = activePath(platform);
  const tmp = `${path}.tmp`;
  const pointer: ActivePointer = { databaseId, openedAt: new Date().toISOString() };
  await platform.fs.writeText(tmp, `${JSON.stringify(pointer, null, 2)}\n`);
  await platform.fs.rename(tmp, path);
}

/** Windows 上目录可能被杀软/预览窗格短暂占用：指数退避重试（§9.3）。 */
async function withRetry<T>(
  action: () => Promise<T>,
  delays = [50, 100, 200, 400, 800],
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      return await action();
    } catch (error) {
      lastError = error;
      const delay = delays[attempt];
      if (delay === undefined) break;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}

export async function commitWorkspace(
  platform: Platform,
  staging: string,
  databaseId: string,
): Promise<void> {
  const target = workspacePath(platform, databaseId);
  const backup = `${target}.bak-${Date.now()}`;
  const hadTarget = await platform.fs.exists(target);
  // Windows 上重命名/覆盖包含 SQLite WAL 连接的目录前，显式释放新旧库的连接句柄，避免共享冲突或僵尸缓存。
  await platform.sql.close(platform.paths.join(staging, LAYOUT.database)).catch(() => undefined);
  if (hadTarget) {
    await platform.sql.close(platform.paths.join(target, LAYOUT.database)).catch(() => undefined);
    await withRetry(() => platform.fs.rename(target, backup));
  }
  try {
    await withRetry(() => platform.fs.rename(staging, target));
  } catch (error) {
    if (hadTarget && (await platform.fs.exists(backup))) {
      await platform.fs.rename(backup, target).catch(() => undefined);
    }
    throw new PlatformError(
      'EIO',
      '导入失败：无法替换本地数据库目录（请关闭占用该目录的程序）',
      error,
    );
  }
  if (hadTarget && (await platform.fs.exists(backup))) {
    await withRetry(() => platform.fs.remove(backup, { recursive: true })).catch(() => undefined);
  }
  await writeActive(platform, databaseId);
}

export async function listWorkspaces(platform: Platform): Promise<string[]> {
  const root = platform.paths.join(platform.paths.dataDir, DB_LAYOUT.workspaceDir);
  if (!(await platform.fs.exists(root))) return [];
  const entries = await platform.fs.listDir(root);
  return entries.filter((e) => e.isDirectory && !e.name.includes('.bak-')).map((e) => e.name);
}

export async function removeTree(platform: Platform, path: string): Promise<void> {
  if (await platform.fs.exists(path)) {
    await platform.fs.remove(path, { recursive: true }).catch(() => undefined);
  }
}

/**
 * 把旧数据库的个人数据文件（收藏、分组、阅读足迹、书签、屏蔽标签）复制到新 `databaseId`。
 * 保留旧文件不删除，目标采用 tmp + rename 原子写入；若源不存在则返回 false。
 */
export async function migrateUserData(
  platform: Platform,
  fromDatabaseId: string,
  toDatabaseId: string,
): Promise<boolean> {
  if (fromDatabaseId === toDatabaseId) return false;
  const source = userPath(platform, fromDatabaseId);
  if (!(await platform.fs.exists(source))) return false;
  const target = userPath(platform, toDatabaseId);
  await platform.fs.mkdir(platform.paths.dirname(target));
  const text = await platform.fs.readText(source);
  const tmp = `${target}.tmp`;
  await platform.fs.writeText(tmp, text);
  await platform.fs.rename(tmp, target);
  return true;
}

export interface StaleCleanupResult {
  readonly removedImports: number;
  readonly removedUpdates: number;
  readonly removedBackups: number;
}

/**
 * 启动时垃圾回收：清理崩溃或目录占用导致的临时残留（`imports/*`、`updates/*`、`workspace/*.bak-*`）。
 * 默认保留最近 1 小时内创建的文件，避免误删刚刚触发的任务；所有清理均为尽力而为，不阻塞启动。
 */
export async function cleanupStaleArtifacts(
  platform: Platform,
  opts: { maxAgeMs?: number; nowMs?: number } = {},
): Promise<StaleCleanupResult> {
  const maxAgeMs = opts.maxAgeMs ?? 60 * 60 * 1000;
  const nowMs = opts.nowMs ?? Date.now();
  let removedImports = 0;
  let removedUpdates = 0;
  let removedBackups = 0;

  async function isStale(path: string): Promise<boolean> {
    try {
      const stat = await platform.fs.stat(path);
      return nowMs - stat.mtimeMs >= maxAgeMs;
    } catch {
      return false;
    }
  }

  const importsRoot = platform.paths.join(platform.paths.dataDir, DB_LAYOUT.importsDir);
  if (await platform.fs.exists(importsRoot)) {
    for (const entry of await platform.fs.listDir(importsRoot).catch(() => [])) {
      if (await isStale(entry.path)) {
        await platform.fs
          .remove(entry.path, { recursive: entry.isDirectory })
          .catch(() => undefined);
        removedImports += 1;
      }
    }
  }

  const updatesRoot = platform.paths.join(platform.paths.dataDir, DB_LAYOUT.updatesDir);
  if (await platform.fs.exists(updatesRoot)) {
    for (const entry of await platform.fs.listDir(updatesRoot).catch(() => [])) {
      if (await isStale(entry.path)) {
        await platform.fs
          .remove(entry.path, { recursive: entry.isDirectory })
          .catch(() => undefined);
        removedUpdates += 1;
      }
    }
  }

  const workspaceRoot = platform.paths.join(platform.paths.dataDir, DB_LAYOUT.workspaceDir);
  if (await platform.fs.exists(workspaceRoot)) {
    for (const entry of await platform.fs.listDir(workspaceRoot).catch(() => [])) {
      if (entry.isDirectory && entry.name.includes('.bak-') && (await isStale(entry.path))) {
        await platform.fs.remove(entry.path, { recursive: true }).catch(() => undefined);
        removedBackups += 1;
      }
    }
  }

  return { removedImports, removedUpdates, removedBackups };
}
