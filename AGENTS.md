# Touhou-Peach-Reader 新前端开发规则

## 1. 任务目标与上下文
- 本项目为 pnpm Workspace Monorepo（`apps/*`、`packages/*`），当前目标是在**保留所有核心功能**的前提下，结合 **Open Design** 重新开发一套前端界面。
- 改造任何模块前，先查阅根目录的 `TohoPR_plan.md`（架构与路由）、`TohoPR_design.md`（接口签名与设计约束）和 `TohoPR_goal.md`（验收单元），并以 `apps/desktop/src/` 中对应模块作为功能与状态流参考。

## 2. 架构边界与硬性禁令
- **禁止擅自改动后端与共享契约**：除非明确指令，否则不要修改 `apps/desktop/src-tauri/` 下的 Rust/Tauri 代码，也不要破坏 `@tpr/core`、`@tpr/schema`、`@tpr/platform` 的既有导出签名。
- **严格隔离 Tauri 依赖**：新前端页面、组件以及 `@tpr/core`、`@tpr/ui`、`@tpr/schema` 中**严禁**直接导入 `@tauri-apps/*`、`node:*` 或访问 `window.__TAURI__`。所有系统能力（文件系统、SQLite、Zip、网络、弹窗）必须通过 `@tpr/platform` 抽象接口调用；Tauri IPC 适配代码仅允许存在于 `apps/desktop/src/platform/tauri.ts`（或独立抽离的 Tauri 平台包）。
- **业务逻辑下沉**：跨页面复用的业务逻辑必须复用或下沉至 `@tpr/core`；新前端只负责视图渲染、局部 UI 状态与路由组装。

## 3. 技术栈与开发节奏
- 前端技术栈：React 19、React Router 8、TypeScript、Tailwind CSS v4、Vite、Biome、pnpm。
- 界面迭代优先使用 `pnpm dev:web`（注入 `packages/platform/src/memory/` 内存实现）在浏览器中快速验证；涉及本地图片/字体（`asset://`）、系统文件对话框、`.tpr` 拖拽或 `Channel` 流式下载进度时，必须在 Tauri 桌面端实测。
- **分模块增量迁移**：按 `shell` → `library` / `search` → `reading` / `favorites` → `editor` / `.tpr` 导入导出与合并 → `settings` / `onboarding` / `blocklist` 顺序逐页落地，**禁止一次性全仓重写**。

## 4. Open Design 协作规范
- 所有视觉样式、色彩层级、字体排版、间距与动效必须严格遵循项目中的 `DESIGN.md`。
- 优先通过 Open Design MCP 生成页面原型并使用 `od-design-refine` 精修视觉细节，再转换为结构清晰的 React + Tailwind CSS v4 组件；避免在组件内硬编码脱离设计 Token 的魔数色值。

## 5. 功能保留与个性化设置裁剪
- **必须完整保留的功能**：
  1. 首页与「随便看看」抽卡（单抽 / 十连抽）
  2. 文章库与系列浏览（全部 / 短篇 / 系列切换、系列折叠与连贯阅读）
  3. 全文检索与筛选（中文全文搜索、作者/译者筛选、`#` 标签联想与多标签交集）
  4. 精选短文与精选系列（含推荐语）
  5. 收藏夹与阅读足迹（收藏持久化、已读状态、0%–100% 阅读进度与一键续读）
  6. `.tpr` 数据库拖拽/GitHub 导入、全库/单篇/多选导出、数据库合并与冲突裁决（保持失败原子回滚）
  7. 内置编辑器、两章九步新手教程、贡献者鸣谢、屏蔽标签、更新源配置与更新检查
- **个性化设置（明确去除自定义壁纸）**：
  - 新前端**不实现**自定义壁纸功能（不做壁纸上传、选择、预览、透明度调节或背景图叠加层），**不调用** `IWallpaperStore`。
  - 全站使用纯色/主题 Surface Token，无需为了兼容任意底图而强行添加毛玻璃或高遮罩层。
  - 保留并完整支持：配色主题（明/暗色）、界面风格、正文字体、字号、行距、段距，上述阅读排版参数必须通过 CSS Variables 注入阅读器容器，严禁写死正文排版样式。
  - **向下兼容要求**：在新前端开发与共存阶段，**不要删除** `apps/desktop/src-tauri/src/commands/wallpaper.rs` 及 `@tpr/platform` 中的 `IWallpaperStore`，避免破坏旧版前端、现有单测及老用户已有配置；读取本地持久化设置时须宽容忽略旧的壁纸字段。

## 6. 交付前必检清单
每次完成一个模块或页面改动后，必须按顺序执行并通过以下检查再结束任务：
1. 运行边界校验脚本（`node scripts/check-boundaries.mjs` 或对应 pnpm 脚本），确保无跨层/非法依赖。
2. 运行 Biome 检查与格式化，确保无 Lint 或类型错误（`tsc --noEmit`）。
3. 运行受影响的单元测试，并对照 `TohoPR_goal.md` 列出本次改动已覆盖的验收项与需人工在 Tauri 桌面端确认的项。

## 7. 程序与数据库双轨发布防冲突守则
- **严格双轨隔离**：
  - **程序轨道**：仅使用 `corepack pnpm release` + `corepack pnpm release:publish`（`scripts/publish-release.mjs`），固定使用语义化标签 `vX.Y.Z`，只上传 `portable.exe` / `x64-setup.exe`，只通过 GitHub Contents API 更新远程孤立分支 `updates/app.json`。
  - **数据库轨道**：仅使用 `corepack pnpm release:db`（`scripts/publish-db.mjs`），固定使用 UTC 标签 `db-YYYYMMDD-HHmmss`，只上传 `.tpr`，只通过 GitHub Contents API 更新远程孤立分支 `updates/db.json`。
- **禁止项（防止新开对话或并行 worktree 冲突）**：
  1. **严禁在本地执行 `git checkout updates`**，也不得把 `app.json` / `db.json` 提交到 `main` 或功能分支。
  2. 发布程序时严禁修改 `updates/db.json` 或使用 `db-*` 标签；发布数据库时严禁修改 `updates/app.json`、严禁使用 `vX.Y.Z` 标签、严禁再从其他 Release 复制 `.exe`。
  3. 发布数据库前必须保持 `databaseId` 与上一版一致（脚本默认强校验，除非明确需要换库并显式传入 `--allow-new-database-id`）。