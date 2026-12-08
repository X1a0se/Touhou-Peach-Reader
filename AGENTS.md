# AGENTS.md

本文件写给在本仓库工作的 agent。产品说明（给人读的）在 [README.md](README.md)，不要搬进来。

**东方 Project 同人图文阅读器**：Tauri 2 桌面应用，前端 React 19 + Vite + Tailwind 4，pnpm workspace。
前端可以脱离 Tauri 在浏览器里预览（`dev:web`），这是默认的开发与验证方式。

## 分层与依赖方向

依赖单向：`apps/desktop` → `packages/{ui,core,platform,schema}`；`packages/ui` → `packages/schema`。

| 位置 | 职责 | 边界 |
| --- | --- | --- |
| `apps/desktop/src/` | 表现层：路由、页面、组件、provider | — |
| `packages/ui/src/` | 设计系统：语义 token、原子组件、图标 | 不依赖 `@tpr/core`、React 之外无第三方 |
| `packages/core/src/` | 业务逻辑与 services | 无 React、无 `node:`、无 Tauri |
| `packages/schema/src/` | 类型与校验 | 无任何依赖 |
| `packages/platform/src/` | 宿主能力（文件、对话框） | 无 React、无 `@tpr/core` |
| `apps/desktop/src-tauri/` | Rust 后端 | 前端永远经 services 触达它 |

页面取数只有一个入口：`useServices()`（`apps/desktop/src/context.tsx`），拿到的对象由 `createServices(platform)` 产出。
页面里直接 `invoke` 或 `import '@tauri-apps/*'` 会同时踩坏浏览器预览与 `check:no-tauri`。

## 常用命令

| 用途 | 命令 |
| --- | --- |
| 装依赖 | `corepack pnpm install` |
| 浏览器预览前端 | `corepack pnpm dev:web` |
| 桌面开发 | `corepack pnpm dev` |
| 单包测试 | `corepack pnpm --filter @tpr/desktop test` |
| **门禁** | `corepack pnpm check` |

`check` = 全量 typecheck + 全部测试 + `check:boundaries` + `check:no-tauri`。这是"做完了"的唯一判据。

## 完成判据

声称完成之前，以下每一条都要成立，并在回复里给出**实际输出**而不是结论：

1. `corepack pnpm check` 0 失败。
2. 新增或修改的行为有对应测试；测试失败就修实现，不改断言。
3. 视觉改动附截图：本机 Edge headless + CDP，`1400×900` 与 `800×900` 各一张，暗色一张。
   起法：`"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" --headless=new --remote-debugging-port=9333`。
   ego-browser 在本机会超时，不要用。
4. 手动验证用 `.tmp/synth-db` 的合成库。

## 代码约定

- ESM：相对导入带 `.js` 后缀（`./context.js`）；类型进用 `import type`（`verbatimModuleSyntax` 已开）。
- `tsconfig` 开了 `strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`：索引结果按 `undefined` 处理，可选属性不要显式传 `undefined`。
- 格式与静态检查走 biome：单引号、分号、尾逗号、行宽 100、2 空格缩进。
- 样式只写语义 token。Tailwind 类名映射自 `packages/ui/src/styles.css` 的 `@theme inline`；页面里不写死颜色与间距。
- 跨页共享状态走 provider（`apps/desktop/src/<feature>/<Name>Provider.tsx`，由 `main.tsx` 挂载），不引全局状态库。
- 组件测试没有 jsdom：用 `renderToStaticMarkup` 做冒烟，先例 `apps/desktop/test/series-meta-sync-dialog.test.ts`。
- 提交信息用 conventional commits，中文描述（`fix: 修复人物检索横幅与结果人物 chip 筛选`）。

## 设计系统不变量

三套风格（`data-style`：paper / minimal / night）× 五配色（`data-palette`：peach / bamboo / moon / scarlet / ink）× 明暗。

- 正文对比度 ≥ 4.5:1，由 `apps/desktop/test/tokens.test.ts` 守着；新增风格或配色要同步 token 与这个测试，不是加个 CSS 文件就完。
- 暗色与"减少动效"是既有承诺，始终可用：动效只动 `transform` / `opacity`，时长走 `--dur-*`，并在 `[data-motion='reduced']` 与 `prefers-reduced-motion` 下关闭位移。
- 组件从 `@tpr/ui` 取；缺组件先在 `packages/ui` 里加并补测试，再在页面用。

## 数据与副作用

- 开发版与已安装正式版共用 `%APPDATA%\com.touhou.peachreader`。跑 `dev` 会写真实用户数据，手动测试一律用合成库。
- 数据格式由 `packages/schema` 定义：改格式要带迁移与 migrate 测试。
- 兼容语义要保住：`settings.json` **不存在**才算新用户；文件存在但字段缺失或读失败，按老用户处理。
- 不要 `git clean -fdx`：`.superpowers/` 是 git-ignored 的账本，删了就找不回进度。

## 已知环境坑

- `pnpm lint` 会在未改动的文件上报大量 CRLF 错误（全仓 CRLF 与 biome `lineEnding=lf` 冲突），属既有状况。门禁不含 lint，不要去"修 325 个错误"。
- Tauri 打包在本机可能失败（VS 18 Insiders 的 `cl.exe` 报 D8050）。前端验证用 `dev:web` 就够，二进制级回归单说。

## 大改动怎么走

1. **隔离**：`git worktree add .agents/worktrees/<name> -b <name>`，把基线 commit 写进计划。
2. **计划**：`docs/superpowers/plans/YYYY-MM-DD-<name>.md`；设计决策进 `docs/design/<topic>/decision.md`。
3. **账本**：`.superpowers/sdd/<plan>/progress.md`，每个任务配 `task-N-brief.md` 与 `task-N-report.md`。
   进度以账本最新一条为准，不要凭记忆接续。
4. **执行**：同一时刻只让一个实现 agent 改仓库；review 另派，只读，可并行。
5. **收尾**：门禁 + 截图 + `docs/releases/<version>.md` + `node scripts/release.mjs`。

文档落点：计划 `docs/superpowers/plans/`、设计决策 `docs/design/`、发布说明 `docs/releases/`、历史账本 `.superpowers/sdd/`。
