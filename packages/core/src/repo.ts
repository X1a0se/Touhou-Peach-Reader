/**
 * 仓库与发布地址（公开发布）。
 *
 * 这里是唯一来源：设置页的「项目仓库」入口、内置默认数据库源与 `updates` 分支静态清单
 * 都从这几个常量派生，避免仓库名散落在 UI、README 与代码里各写一份。
 */
export const REPOSITORY_OWNER = 'X1a0se';
export const REPOSITORY_NAME = 'Touhou-Peach-Reader';

/** 仓库首页（设置页「喜欢就给个star⭐吧」跳这里） */
export const REPOSITORY_URL = `https://github.com/${REPOSITORY_OWNER}/${REPOSITORY_NAME}`;

/** 发布页：latest 由 GitHub 解析到最新的正式 release */
export const REPOSITORY_RELEASES_URL = `${REPOSITORY_URL}/releases`;

/** 静态更新清单所在的独立孤立分支（只存放 app.json 与 db.json） */
export const UPDATES_BRANCH = 'updates';

/** 官方程序更新静态清单（绕开 GitHub API 匿名 60 次/小时限流） */
export const DEFAULT_APP_MANIFEST_URL = `https://raw.githubusercontent.com/${REPOSITORY_OWNER}/${REPOSITORY_NAME}/${UPDATES_BRANCH}/app.json`;

/** 官方数据库更新静态清单（绕开 GitHub API 匿名 60 次/小时限流） */
export const DEFAULT_DB_MANIFEST_URL = `https://raw.githubusercontent.com/${REPOSITORY_OWNER}/${REPOSITORY_NAME}/${UPDATES_BRANCH}/db.json`;

/** 发布产物的文件名前缀，例如 `TouhouPeachReader-0.1.10-x64-setup.exe` */
export const REPOSITORY_APP = 'TouhouPeachReader';

/**
 * 内置默认数据库源。
 *
 * 保持 `/releases/latest` 形式兼容老配置与单测；解析官方仓库时会自动优先读取
 * `DEFAULT_DB_MANIFEST_URL`（`updates/db.json`），失败时再回退 Releases API。
 */
export const DEFAULT_DATABASE_SOURCE = `${REPOSITORY_RELEASES_URL}/latest`;
