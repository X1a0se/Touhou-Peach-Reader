# 前端视觉重构、动效与新手教程 Implementation Plan（v4）

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 给桌面端做三套与现在明显不同、更简洁的界面风格（纸本书斋、极简现代、幻想夜色，用户在设置里切换），加入流畅但克制的动效，导航改为分组侧边栏，并加入新手教程（符合条件时首次启动的分步引导 + 可随时重看的教程页，含编辑器、导出、合并等进阶功能）。所有改动前先做好可验证的完整备份，任何阶段都能回档。

**Architecture:** `packages/ui` 提供主题变量、基础组件和图标，`apps/desktop` 负责外壳、页面和教程。`@tpr/core` 新增设置字段及兼容读取。新手教程由 `apps/desktop/src/onboarding/` 下的纯函数（步骤数据、状态机、定位计算）加两个 React 组件（浮层、教程页）组成；「是否看过引导」「界面风格」「减少动效」分别存在 `settings.json` 的新字段 `onboardingCompleted`、`uiStyle`、`reduceMotion`。风格用 `<html data-style>` 切换，与现有的 `data-palette`（配色）和 `.dark`（明暗）叠加。动效只用 CSS transition / keyframes 和浏览器自带的 View Transitions API，不引入动画库。全部开发在独立分支 `frontend-refresh` 上进行，`master` 保持不动，直到用户验收后再合并。

**Tech Stack:** TypeScript 7 + React 19 + react-router 8（hash 路由）+ Tailwind v4（CSS-first token）+ vitest 5 + biome + pnpm workspace，Tauri 2 壳不变。

**版本记录：**
- v1（2026-11-27 14:18）：初稿，含 4 个待确认问题。
- v2（2026-11-27 14:40）：按用户答复修订——①升级用户不自动弹出引导，但可随时重看；②导航用侧边栏；③换一个明显不同的视觉风格；④引导覆盖进阶功能；⑤改动前严格备份、方便回档。新增 Task 0（备份）与 Task 1（风格样稿，需用户选定后才继续）。
- v3（2026-11-27 14:50）：按用户要求「三个风格都做」「加入动画等效果」修订。三套风格全部实现并可在设置里切换（设计决策 3）；新增动效设计（设计决策 10）与 Task 8「动效」；原 Task 8 验证顺延为 Task 9；Task 1 从「三选一」改为「三套都过目确认」。
- v4（2026-11-27）：补充主要页面布局、动效与键盘验收，安排隔离的桌面测试环境。

---

## 现状（2026-11-27 读代码所得）

- 仓库：`master` 分支，HEAD `d9e6f17 docs: 更新面向新用户的 README 使用指南`，远端 `origin = https://github.com/X1a0se/Touhou-Peach-Reader.git`。未跟踪文件：`.local/`、`README.pdf`、本计划文档。工作区约 468 MB（含 `node_modules` 与 `target`）。
- 用户数据：`%APPDATA%\com.touhou.peachreader`，含 `settings.json`、`active.json`、`user/`、`backup/`、`exports/`、`imports/`、`workspace/` 等。**开发版（`pnpm dev`）与已安装的正式版共用这个目录**，所以开发时的手动测试会直接读写真实数据。
- 外壳：`apps/desktop/src/pages/Layout.tsx` 顶部两行 header（返回按钮、🍑、应用名、副标题、版本徽章、平台 chip）+ 12 个横向滚动的胶囊导航 + 一行讲数据目录的页脚。
- 首页 `apps/desktop/src/pages/HomePage.tsx` 直接显示 `databaseId · v版本 · schema N` 和每篇文章的 id。
- 主题 `packages/ui/src/styles.css`：`:root` 上的语义变量（`--background --foreground --surface --surface-strong --border --muted --muted-foreground --primary --accent --accent-soft --ring --radius`），5 套配色（`peach bamboo moon scarlet ink`，设置页标签为 桃夭/竹青/月白/绯红/墨染）× 明暗；`html` 上两团径向渐变；`Panel` 有内高光 + 大投影 + 毛玻璃。
- 设置 `packages/core/src/settings/index.ts`：`AppSettings`、`DEFAULT_SETTINGS`（L68）、`parseSettings`（L143，宽容解析，未知字段丢弃）、`sanitize`、`createSettings`（L276，`read()` 在文件不存在、读失败、JSON 不合法、字段不合法时分别回退默认值）。
- 书库状态：`apps/desktop/src/library/useLibrary.ts:19` `export type LibraryStatus = 'loading' | 'empty' | 'ready'`，通过 `useLibraryContext()` 读取。
- 组件与测试：`@tpr/ui` 没有图标库、没有 shadcn 原子组件；唯一弹窗先例是 `apps/desktop/src/components/SeriesMetaSyncDialog.tsx:281`（`role="dialog" aria-modal="true"`）。桌面端测试无 jsdom，组件冒烟用 `renderToStaticMarkup`（先例 `apps/desktop/test/series-meta-sync-dialog.test.ts`）。
- 体量：`EditorPage.tsx` 3462 行，`SettingsPage.tsx` 1093 行，其余页面 100–450 行。
- 新手说明只在 `README.md` 的「一、快速上手」与「四、进阶功能」里。

## 设计决策（附理由）

1. **备份先行，开发在分支上。** 备份分三层：代码（annotated tag + 完整 `git bundle`）、未跟踪文件（`.local/`、`README.pdf` 原样复制）、用户数据目录（整目录复制 + 文件清单校验）。备份放在仓库外的 `D:\Work of DSH\backups\touhou-peach-reader\20261127-pre-frontend-refresh\`，避免被 `git clean` 或误删波及。开发在 `frontend-refresh` 分支（独立 worktree），每个任务通过后打检查点 tag，回档粒度到单个任务。
2. **导航改为左侧分组侧边栏**（用户已确认）。分组：
   - 阅读：首页、文章库、搜索、精选短文、精选系列
   - 我的：收藏、足迹
   - 创作与管理：导入、编辑器、合并
   - 其他：新手教程（新增）、鸣谢、设置

   窗口宽度 < 1024px 时收成 56px 宽的图标栏，文字标签保留为 `sr-only`。
3. **三套风格都做，用户在设置里切换**（用户已确认）。设置的「外观」里新增「界面风格」，三个选项：

   | 风格 id | 名称 | 关键词 | 做法 | 风险 |
   |---|---|---|---|---|
   | `paper` | 纸本书斋（默认） | 安静、像在翻书 | 米白纸色底、墨色正文、标题用衬线字体栈、细线分隔代替浮起的卡片、圆角 4px、强调色只用在选中态和主按钮（桃夭配色下是朱砂红，像印章） | Windows 没有预装好看的中文衬线体，回退到宋体时标题偏细；只用于标题，正文仍由阅读字体设置决定 |
   | `minimal` | 极简现代 | 干净、工具感 | 中性灰底、无衬线、8px 圆角、大留白、几乎无阴影、强调色只出现在一处 | 与「东方同人书库」的气质距离较远，但最接近旧版观感 |
   | `night` | 幻想夜色 | 东方 Project 氛围 | 深靛蓝底、金色点缀、导航条目带小几何纹样；浅色模式为暖灰底 + 靛蓝文字 | 装饰多，长时间阅读容易累；浅色模式最难调，Task 1 重点看 |

   实现方式：现有 CSS 变量分成两层叠加。
   - **风格层** `[data-style]` 决定「形」：圆角、边框粗细、阴影、卡片是否浮起、标题字体、中性色（底色、正文、表面、边框、弱化文字）、动效节奏。
   - **配色层** `[data-palette]` 决定「色」：`--primary --primary-foreground --accent --accent-soft --ring`。同一配色在三种风格下按需调明度，例如桃夭在纸本里是朱砂红，在夜色深底上是偏亮的桃粉。
   - 组合共 3 风格 × 5 配色 × 明暗 = 30 种，不靠肉眼逐一检查：Task 3 加一个读取 CSS 的测试，确认每种组合都定义了全部变量，并且正文/底色、弱化文字/底色、主按钮文字/主按钮底色的对比度都 ≥ 4.5:1（WCAG AA）。为此色值统一写 6 位十六进制。
   - 选择器写成 `[data-style='night']` 这种属性选择器，不写 `:root` 前缀。这样设置页的预览卡片可以在局部套用任意风格。
   - **默认风格**：新老用户都是「纸本书斋」。老用户升级后直接看到新风格，这正是"换一个不同的风格"的目的；配色、明暗、壁纸设置不变。想要接近旧版观感可以选「极简现代」。旧版风格不保留为第四个选项，因为要多维护一整套 30 种组合，收益小。
   - 5 个配色 id 与中文名不变（老用户 `settings.json` 里的 `palette` 继续有效）；明暗、壁纸、阅读排版设置不变；组件继续只用语义变量。
4. **主界面隐藏技术信息。** `databaseId`、`schemaVersion`、平台类型、文章 id、数据目录说明移到「设置 → 关于 / 当前数据库」。
5. **沿用现有 npm 依赖。** 约 16 个图标写成内联 SVG 组件放在 `packages/ui/src/icons/`；浮层自绘，沿用 `SeriesMetaSyncDialog` 的写法。中文衬线字体只用系统字体栈，不打包字体文件（思源宋体子集也有数 MB，若用户想要可另议）。
6. **引导只对新用户自动弹出，所有人都能重看**（用户已确认）。规则：
   - `settings.json` 新增布尔字段 `onboardingCompleted`。全新安装（文件不存在）时默认 `false`。
   - **已有 `settings.json` 但缺这个字段 → 解析为 `true`**（视为老用户）。设置文件存在但读失败、不是合法 JSON、字段不合法时，同样按 `true` 处理，因为文件存在就说明用过旧版。
   - 自动弹出还要求**本次启动时书库为空**（`LibraryStatus === 'empty'`）。这样即使老用户从没改过设置、没有 `settings.json`，只要书库里有数据就不会被打扰。
   - 完成或跳过都保存 `onboardingCompleted: true`。侧边栏「新手教程」、教程页的「重新播放引导」、设置页「关于」里的按钮都能随时重播，重播不受上述条件限制。
   - 不再使用 v1 里的 `tutorialVersionSeen` 版本号：用户要求升级后不弹，版本号机制正是为了「改版后再弹一次」，现在用不上（YAGNI）。
7. **引导分两章，覆盖进阶功能**（用户已确认）。基础章自动打开后由用户逐步推进，共 6 步。最后一步提供「继续了解进阶功能」，进入进阶章 3 步（编辑器、导出分享、合并）。教程页 `/guide` 把两章 9 节全部列出，每节可「去看看 →」。拆成两章是为了让只想看书的新用户 6 步就能结束。
8. **空书库时首页把「下载官方数据库」放第一位**，本地 `.tpr` 导入放第二位，与 README 的推荐一致。
9. **编辑器页不做结构拆分**，只吃新的 token 与基础组件样式。
10. **动效：流畅但克制，可以关掉**（用户新增要求）。原则：
    - 只动 `transform` 和 `opacity`，不触发重排。唯一例外是侧边栏收起/展开的宽度过渡（单个元素，代价可接受）。
    - 时长 120–320ms；进入用减速曲线，退出用加速曲线。时长与曲线做成 token（`--dur-fast --dur-base --dur-slow --ease-out --ease-in`），三种风格各有节奏：纸本偏柔，极简最短，夜色稍长并带轻微光晕。
    - 文章详情的入站与出站导航直接切换。正文、滚动、章节切换和阅读位置恢复保持静止。
    - 系统开启「减少动态效果」，或设置里打开新增的「减少动效」开关时，位移和缩放全部取消，最多保留 120ms 的淡入淡出，关闭骨架微光、列表错峰和进度条补间。

    | 场景 | 效果 | 实现 |
    |---|---|---|
    | 页面切换 | 旧页淡出，新页淡入并上移 8px，约 200ms；侧边栏和壁纸不动 | react-router 的 `viewTransition` 导航选项 + `::view-transition-old/new(page)` 样式；环境不支持 View Transitions 时直接切换 |
    | 侧边栏选中 | 选中底色块从旧条目滑到新条目 | 选中条目里的指示块设 `view-transition-name: nav-indicator`，随页面切换一起过渡 |
    | 侧边栏收起/展开 | 宽度 240 ↔ 56px，文字淡出 | CSS `transition: width` |
    | 卡片与列表 | 卡片悬停上浮 2px、阴影加深（夜色改为边框微光）；列表首屏前 12 项依次淡入，每项间隔 16ms，末项在 320ms 内结束 | `:hover` transition；`.tpr-stagger` + `--i` 变量计算 `animation-delay` |
    | 按钮 | 按下缩到 0.97 | `:active` transform |
    | 加载 | 懒加载页面和列表数据加载时显示骨架屏微光；150ms 内完成的加载不显示骨架，避免一闪 | 新增 `Skeleton` 组件 + `useDelayedFlag` |
    | 弹窗与浮层 | 遮罩淡入，卡片从 0.96 放大并淡入；关闭时反向播放后再卸载 | keyframes + `usePresence` |
    | 新手引导 | 高亮框在步骤之间平滑移动到下一个锚点，卡片跟随 | 高亮框位置用 `transform: translate()`，配 280ms transition |
    | 切换风格/配色/明暗 | 整屏交叉淡入，不再"啪"地一下变色 | `document.startViewTransition` |
    | 收藏 | 星标点亮时轻微弹一下 | keyframes 缩放 1 → 1.25 → 1，240ms |
    | 导入进度、更新横幅 | 横幅从顶部滑入；进度条平滑增长 | `translateY`；进度条用 `transform: scaleX()` |

    Windows 桌面端使用 WebView2，View Transitions API 的可用性取决于运行时版本。代码先检测 `document.startViewTransition` 是否存在，不存在（例如在旧浏览器里预览 `dev:web`）就直接切换，不报错。

### 主要页面布局

- 首页把当前最有用的操作放在首屏。空库先显示「下载官方数据库」，再给出本地导入。有库时把继续阅读放在随机和精选之前。
- 文章库与搜索使用统一的页面标题、筛选栏和结果区。卡片重点显示封面、标题和作者，长标题可换行。
- 阅读页将收藏、目录和章节操作集中在正文外围。验收覆盖长文、插图、章节导航和阅读位置恢复。
- 设置按外观、阅读排版和壁纸等分区。侧边栏在窄窗下提供图标导航，保留可访问名称、当前页标志和键盘焦点。

### 引导步骤（文案初稿，可在 Task 6 评审时调整）

基础章 `basic`：

| # | id | 锚点 `data-tour` | 标题 | 正文 | 去看看 |
|---|---|---|---|---|---|
| 1 | `welcome` | 无（居中） | 欢迎来到东方桃图吧大书库 | 这是一个本地阅读器：作品装在 .tpr 数据库包里，阅读、收藏、足迹都只保存在你自己的电脑上。花半分钟认识一下吧。 | — |
| 2 | `import` | `nav-import` | 第一步：导入数据库 | 书库一开始是空的。在「导入」页点「下载并导入」即可获取官方最新数据库；已经有 .tpr 文件的话，直接拖进窗口也行。 | `/import` |
| 3 | `browse` | `nav-articles` | 找文章 | 「文章库」按封面浏览全部作品；「搜索」能查标题、正文、作者和标签，输入 # 可以联想标签。 | `/articles` |
| 4 | `discover` | `nav-home` | 不知道看什么？ | 首页的「随机一篇」和「十连抽」帮你挑；「精选短文」「精选系列」里是带推荐语的佳作。 | `/` |
| 5 | `mine` | `nav-favorites` | 收藏与足迹 | 文章页点「☆ 收藏」加入收藏夹；读过的文章自动记进「足迹」，下次打开会回到上次读到的位置。 | `/favorites` |
| 6 | `settings` | `nav-settings` | 调成你喜欢的样子 | 「设置」里可以切换三种界面风格，换配色、字体、字号和壁纸，也能屏蔽不想看的标签。想再看这份教程，点侧边栏的「新手教程」。 | `/settings` |

进阶章 `advanced`：

| # | id | 锚点 | 标题 | 正文 | 去看看 |
|---|---|---|---|---|---|
| 1 | `editor` | `nav-editor` | 自己录入和整理 | 「编辑器」可以新建或修改文章、系列、作者、标签、图片和推荐语。编辑时每 600 毫秒自动存草稿，意外关闭也能从左侧「草稿」恢复。 | `/editor` |
| 2 | `export` | `nav-home` | 导出与分享 | 首页或编辑器里的「导出全库 .tpr」可以完整备份；在编辑器的文章列表里勾选几篇，就能只导出它们，发给朋友或书库维护者。 | `/editor` |
| 3 | `merge` | `nav-merge` | 合并别人的数据库 | 拿到别人导出的 .tpr，想并入自己的库而不是覆盖时，用「合并」。程序会先给出新增、更新、冲突的预览，确认后才写入。更新官方库前，如果你改过本地内容，记得先导出备份。 | `/merge` |

---

## Global Constraints

- **产品代码改动从 Task 0 校验备份后开始。**
- 所有改动只在 `frontend-refresh` 分支提交；不 push、不合并到 `master`、不发版，除非用户明确同意。不使用 `git reset --hard`、`git push --force`、`git clean -fdx`。
- 动用户数据目录（`%APPDATA%\com.touhou.peachreader`）前必须先关闭正在运行的桃图吧程序；改名或替换该目录属于「难以撤销的操作」，执行前向用户确认。
- 不引入新的 npm / crates 依赖（包括 framer-motion 之类的动画库）；不新增组件测试库。
- `@tpr/ui` 不得 import `@tpr/core`、`@tauri-apps/*`、`node:*`（`scripts/check-boundaries.mjs`）；`@tpr/ui` 不依赖路由，含 `<Link>` 的组件放 `apps/desktop`。
- 现有路由路径全部保留，只新增 `/guide`。
- 设置新字段是加法：旧版程序读到新 `settings.json` 时会丢弃未知字段（`parseSettings` 只取已知字段），所以回档到旧版程序不会出错。不改 `.tpr` 包格式、不升 `manifest.schemaVersion`、不升 SQLite 版本。
- 5 个配色 id（`peach bamboo moon scarlet ink`）与中文名不变；明暗、壁纸、阅读排版设置升级后继续生效。新增的 `uiStyle`、`reduceMotion` 同样是加法字段。
- 动效只动 `transform` / `opacity`（侧边栏宽度例外）；必须同时遵守系统「减少动态效果」和 `reduceMotion` 设置；文章正文区域不加动画。
- 壁纸层只在 `Layout` 渲染一份；背景画在 `html`，`body` 保持 `transparent`（`TohoPR_design.md` §13.1）。`TagLinks` 不得放进 `<a>` / `<button>` 内（§13.2）。
- biome 风格：2 空格、单引号、分号、行宽 100；注释与界面文案用中文。
- `apps/desktop/tsconfig.json` 的 `include` 不含 `test/`，桌面端测试的类型错误只能靠 vitest 跑出。
- 每个任务结束前必须全绿：`corepack pnpm typecheck`、`corepack pnpm test`、`node scripts/check-boundaries.mjs`、`node scripts/check-no-tauri.mjs`。

## Review Focus

- **老用户不被打扰**：有 `settings.json` 无新字段 → `true`；无 `settings.json` 但书库非空 → 不弹。两条都要有测试。
- **新用户只弹一次**：完成、跳过、Esc 关闭都写 `onboardingCompleted: true`；保存失败时本次会话不再弹，只在控制台告警。
- **等数据就绪再判断**：`SettingsProvider` 初始值是 `DEFAULT_SETTINGS`（`onboardingCompleted = false`），书库初始是 `loading`；任何一个没就绪时判断，都会让老用户每次启动闪一下引导。
- **锚点缺失**：窄栏、页面卸载锚点、引导中途切页时，浮层退回居中卡片，不能定位到 (0,0) 或抛错。
- **可访问性**。用 Tab、Shift+Tab、方向键和 Esc 完成教程操作，关闭后焦点回到入口。见 Task 7。
- **30 种风格 × 配色 × 明暗组合都看得清**：由 Task 3 的 token 测试自动保证变量齐全、对比度 ≥ 4.5:1；有壁纸时再人工抽查。
- **动效不卡、不打扰**：文章库长列表滚动和切页时，开发者工具 Performance 面板无持续掉帧；打开「减少动效」或在开发者工具模拟 `prefers-reduced-motion: reduce` 后没有位移动画；阅读正文时没有任何东西在动。
- **启动外观**。保存夜色和深色后冷启动，首个可交互画面已应用保存的外观。
- **回档可用**：Task 0 的恢复步骤要实际演练一次（从 bundle 克隆到临时目录并跑通 `typecheck`）。

---

## 文件结构

| 文件 | 动作 | 职责 |
|---|---|---|
| `D:\Work of DSH\backups\touhou-peach-reader\20261127-pre-frontend-refresh\` | 建（仓库外） | 代码 bundle、未跟踪文件、用户数据副本、校验清单、`RESTORE.md` |
| `docs/design/frontend-refresh/mockups/{paper,minimal,night}.html` | 建 | 三套风格样稿，含动效演示（纯静态，不进构建） |
| `docs/design/frontend-refresh/decision.md` | 建 | 记录用户对三套风格的确认与调整意见、最终 token 表 |
| `packages/core/src/settings/index.ts` | 改 | `onboardingCompleted`、`uiStyle`、`reduceMotion` 字段，解析、清洗、读失败分支 |
| `packages/core/test/settings.test.ts` | 改 | 新字段测试 |
| `packages/ui/src/styles.css` | 改 | 保留 Tailwind 映射、壁纸层；引入下面的风格与动效文件；删除旧配色块 |
| `packages/ui/src/themes/{paper,minimal,night}.css` | 建 | 每种风格的形状、中性色、动效节奏，以及 5 配色 × 明暗的色值 |
| `packages/ui/src/motion.css` | 建 | keyframes、view-transition 样式、`.tpr-stagger`、减少动效时的覆盖 |
| `packages/ui/src/components/Skeleton.tsx` | 建 | 骨架屏 |
| `packages/ui/test/tokens.test.ts` | 建 | 30 种组合的变量完整性与对比度 |
| `apps/desktop/index.html` | 改 | `<html>` 预置 `data-style="paper"`，防止启动闪烁 |
| `apps/desktop/src/settings/SettingsProvider.tsx` | 改 | 把 `uiStyle`、`reduceMotion` 写到 `<html>` 的 `data-style`、`data-motion`；切换时交叉淡入 |
| `apps/desktop/src/components/StylePicker.tsx` | 建 | 设置页的三选一风格卡片（带局部预览） |
| `apps/desktop/src/motion/{viewTransition,stagger,presence,useDelayedFlag}.ts` | 建 | 动效工具函数与 hook |
| `packages/ui/src/components/{Panel,Button,SectionHeading,EmptyState}.tsx` | 改 | 按新风格调整外观，props 不变 |
| `packages/ui/src/components/PageHeader.tsx` | 建 | 统一页面标题区 |
| `packages/ui/src/icons/index.tsx` | 建 | 内联 SVG 图标 |
| `packages/ui/src/index.ts` | 改 | 导出新组件与图标 |
| `apps/desktop/src/shell/nav.ts` | 建 | 导航分组数据 `NAV_GROUPS` |
| `apps/desktop/src/shell/Sidebar.tsx` | 建 | 侧边栏 |
| `apps/desktop/src/pages/Layout.tsx` | 改 | 侧边栏 + 精简顶栏 + 主内容区 + 挂载引导 |
| `apps/desktop/src/components/HomeEmptyState.tsx` | 建 | 空书库首页 |
| `apps/desktop/src/pages/HomePage.tsx`、`SettingsPage.tsx` 及其余页面（除 `EditorPage`） | 改 | 换 `PageHeader`、隐藏技术信息、设置页分区目录 |
| `apps/desktop/src/onboarding/steps.ts` | 建 | 两章步骤数据 |
| `apps/desktop/src/onboarding/tour.ts` | 建 | 状态机与自动弹出判断 |
| `apps/desktop/src/onboarding/anchor.ts` | 建 | 高亮框与卡片定位 |
| `apps/desktop/src/onboarding/OnboardingProvider.tsx` | 建 | 上下文、自动弹出、保存 |
| `apps/desktop/src/onboarding/TourOverlay.tsx` | 建 | 遮罩、高亮、步骤卡片 |
| `apps/desktop/src/pages/GuidePage.tsx` | 建 | `/guide` 教程页 |
| `apps/desktop/src/router.tsx` | 改 | 新增懒加载路由 `guide` |
| `apps/desktop/test/{nav,sidebar,home-empty,style-picker,tour,anchor,tour-overlay,guide-page,motion}.test.ts`、`apps/desktop/test/page-header.test.ts` | 建 | 对应测试 |
| `TohoPR_design.md`、`README.md`、`docs/screenshots/frontend-refresh/` | 改 / 建 | 设计记录、使用说明、前后对比截图 |

---

### Task 0: 备份与隔离分支

**Files:**
- Create（仓库外）: `$B/repo.bundle`、`$B/untracked/`、`$B/appdata/`、`$B/manifest-*.txt`、`$B/RESTORE.md`，其中 `B="/d/Work of DSH/backups/touhou-peach-reader/20261127-pre-frontend-refresh"`

**Interfaces:**
- Produces: tag `backup/pre-frontend-refresh`（指向备份时的 `master` HEAD，当前为 `d9e6f17`）；分支 `frontend-refresh` 及其 worktree；后续任务的检查点 tag 命名规则 `checkpoint/frontend-refresh/task-N`

- [ ] **Step 1: 确认起点**

```bash
git status --porcelain --ignored > /tmp/tpr-status.txt; git rev-parse HEAD; git branch --show-current
```
Expected: 分支 `master`；未跟踪只有 `.local/`、`README.pdf` 和 `docs/superpowers/plans/` 下的计划文档。若出现其它未提交改动，停下来问用户，不要替用户提交或丢弃。

- [ ] **Step 2: 建备份目录并打 tag**

```bash
B="/d/Work of DSH/backups/touhou-peach-reader/20261127-pre-frontend-refresh"
test ! -e "$B" || { echo "备份目录已存在，停止"; exit 1; }
mkdir -p "$B"
git tag -a backup/pre-frontend-refresh -m "前端重构开始前的备份点" HEAD
git rev-parse HEAD > "$B/HEAD.txt"
cp /tmp/tpr-status.txt "$B/git-status.txt"
```

- [ ] **Step 3: 完整代码 bundle 并校验**

```bash
git bundle create "$B/repo.bundle" --all
git bundle verify "$B/repo.bundle"
```
Expected: `The bundle records a complete history` 且 `is okay`。

- [ ] **Step 4: 复制未跟踪文件**

```bash
mkdir -p "$B/untracked"
cp -a .local README.pdf "$B/untracked/"
cp -a docs/superpowers/plans "$B/untracked/plans"
diff -r .local "$B/untracked/.local" && cmp README.pdf "$B/untracked/README.pdf"
```
Expected: 两条比较都无输出、退出码 0。

- [ ] **Step 5: 复制用户数据目录并做清单校验**

先让用户关闭桃图吧程序（正式版和 `pnpm dev` 都要关）。

```bash
SRC="$APPDATA/com.touhou.peachreader"
cp -a "$SRC" "$B/appdata"
( cd "$SRC" && find . -type f -printf '%P\t%s\n' | sort ) > "$B/manifest-src.txt"
( cd "$B/appdata" && find . -type f -printf '%P\t%s\n' | sort ) > "$B/manifest-copy.txt"
diff "$B/manifest-src.txt" "$B/manifest-copy.txt" && wc -l "$B/manifest-src.txt"
( cd "$SRC" && find . -type f -size -5M -exec sha256sum {} + | sort -k2 ) > "$B/sha256-small.txt"
( cd "$B/appdata" && sha256sum -c "$B/sha256-small.txt" --quiet )
```
Expected: 两份清单完全相同；小文件（含 `settings.json`、`active.json`、`user/` 下的收藏与足迹）sha256 全部通过。大文件按大小比对。

- [ ] **Step 6: 写恢复说明 `$B/RESTORE.md`**

内容至少包括（照抄下面的命令，填入 Step 2 记录的哈希）：

```markdown
# 回档说明（前端重构前备份，2026-11-27）
起点提交：<HEAD.txt 里的哈希>，tag backup/pre-frontend-refresh

## 只想放弃某个任务
git switch frontend-refresh && git revert <该任务的提交>   # 或回到上一个 checkpoint tag 新开分支

## 放弃整个重构
git switch master          # master 在重构期间从未改动
（确认无误后再由用户决定是否删除 frontend-refresh 分支和 worktree）

## 仓库本身损坏
git clone "<B>/repo.bundle" Touhou-Peach-Reader-restored
再把 <B>/untracked/ 下的 .local、README.pdf 复制回去

## 用户数据出问题
1. 关闭桃图吧程序
2. 把 %APPDATA%\com.touhou.peachreader 改名为 com.touhou.peachreader.broken-<日期>
3. cp -a "<B>/appdata" "$APPDATA/com.touhou.peachreader"
4. 用 manifest-src.txt 比对一次
```

- [ ] **Step 7: 演练一次恢复**

```bash
git clone "$B/repo.bundle" /tmp/tpr-restore-drill
git -C /tmp/tpr-restore-drill log --oneline -1
```
Expected: 最新提交与 `HEAD.txt` 一致。演练目录用完后告诉用户路径，由用户决定是否删除。

- [ ] **Step 8: 建隔离分支与 worktree**

用 `create_worktree`（或 `git worktree add ../Touhou-Peach-Reader-frontend-refresh -b frontend-refresh backup/pre-frontend-refresh`），在新 worktree 里 `corepack pnpm install --frozen-lockfile`，再跑一次基线：

```bash
corepack pnpm typecheck && corepack pnpm test
```
Expected: 全绿。若基线就有失败，记录下来报告用户，不要在本计划里顺手修。然后把本计划文档复制进 worktree 并作为分支上的第一个提交：

```bash
git add docs/superpowers/plans/2026-11-27-frontend-refresh-and-onboarding.md
git commit -m "docs: 前端视觉重构与新手教程实施计划"
git tag checkpoint/frontend-refresh/task-0
```

**之后每个任务的最后一步都是：全绿 → commit → `git tag checkpoint/frontend-refresh/task-N`。**

---

### Task 1: 三套风格样稿（用户逐一确认后才能进入 Task 3）

**Files:**
- Create: `docs/design/frontend-refresh/mockups/paper.html`、`minimal.html`、`night.html`
- Create: `docs/design/frontend-refresh/decision.md`

**Interfaces:**
- Produces: 三套风格各自的 token 表（中性色、形状、字体、动效节奏 + 5 配色 × 明暗的 `--primary --primary-foreground --accent --accent-soft --ring`），写在 `decision.md`，Task 3 照抄

- [ ] **Step 1: 做三个样稿**

每个样稿是单文件 HTML（内联 CSS 和少量 JS、无外部资源），画同一组内容：侧边栏（含分组与选中态）、首页（统计、随机一篇、最近更新）、文章详情开头一屏、一张引导卡片。顶部切换按钮：5 套配色 × 明 / 暗。

样稿里同时演示动效，让用户看到实际手感：点侧边栏条目时的页面切换与选中块滑动、卡片悬停、列表依次淡入、引导高亮框移动、切换配色的交叉淡入。再放一个「减少动效」开关，用来对比。各风格做法见「设计决策 3」与「设计决策 10」。纸本书斋的标题字体栈：`'Noto Serif SC', 'Source Han Serif SC', 'Songti SC', 'STSong', 'SimSun', serif`。

- [ ] **Step 2: 截图并请用户过目**

每个样稿截「桃夭浅色」「墨染深色」两张，存 `docs/screenshots/frontend-refresh/mockup-<风格>-<配色>-<明暗>.png`；三个 HTML 文件路径一并发给用户，让用户直接在浏览器里点开体验动效。**停在这里等用户答复。** 三套都要做，所以这里不是三选一，而是逐套确认"这套可以"或给出修改意见（颜色、字体、动效快慢等），按意见改到确认为止。

- [ ] **Step 3: 记录决定**

在 `decision.md` 写：每套风格的确认结论、用户意见要点、最终 token 表、字体栈、圆角、阴影、边框规则、动效时长与曲线。

- [ ] **Step 4: Commit + tag**

```bash
git add docs/design/frontend-refresh docs/screenshots/frontend-refresh
git commit -m "design: 三套界面风格样稿与确认记录"
git tag checkpoint/frontend-refresh/task-1
```

---

### Task 2: 设置新增 `onboardingCompleted`、`uiStyle`、`reduceMotion`

**Files:**
- Modify: `packages/core/src/settings/index.ts`（`AppSettings`、`DEFAULT_SETTINGS` L68、`parseSettings` L143、`sanitize`、`createSettings` 的 `read()` L282-309）
- Test: `packages/core/test/settings.test.ts`

**Interfaces:**
- Produces:
  - `AppSettings.onboardingCompleted: boolean`，`DEFAULT_SETTINGS.onboardingCompleted === false`
  - `export type UiStyleId = 'paper' | 'minimal' | 'night'`，`export const UI_STYLES: readonly UiStyleId[]`，`AppSettings.uiStyle: UiStyleId`，默认 `'paper'`
  - `AppSettings.reduceMotion: boolean`，默认 `false`（`false` 表示跟随系统，`true` 表示强制减少动效）
  - `SettingsPatch` 自动包含这三个可选字段

- [ ] **Step 1: 写失败测试**（追加到 `packages/core/test/settings.test.ts`）

```ts
describe('settings: 新手引导完成标记', () => {
  it('全新安装（没有设置文件）默认未完成', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    expect((await createSettings(platform).load()).onboardingCompleted).toBe(false);
  });

  it('已有设置文件但缺字段：视为老用户，已完成', () => {
    expect(parseSettings({ theme: 'dark' })?.onboardingCompleted).toBe(true);
  });

  it('显式 false 保持 false，非布尔值视为已完成', () => {
    expect(parseSettings({ onboardingCompleted: false })?.onboardingCompleted).toBe(false);
    expect(parseSettings({ onboardingCompleted: 'no' })?.onboardingCompleted).toBe(true);
  });

  it('设置文件存在但不是合法 JSON：回退默认值，但视为已完成', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    await platform.fs.writeText('/app/settings.json', '{oops');
    const loaded = await createSettings(platform).load();
    expect(loaded.onboardingCompleted).toBe(true);
    expect(loaded.theme).toBe(DEFAULT_SETTINGS.theme);
  });

  it('界面风格：缺省和非法值都回退 paper', () => {
    expect(parseSettings({})?.uiStyle).toBe('paper');
    expect(parseSettings({ uiStyle: 'night' })?.uiStyle).toBe('night');
    expect(parseSettings({ uiStyle: 'classic' })?.uiStyle).toBe('paper');
  });

  it('减少动效：缺省 false，只接受布尔值', () => {
    expect(parseSettings({})?.reduceMotion).toBe(false);
    expect(parseSettings({ reduceMotion: true })?.reduceMotion).toBe(true);
    expect(parseSettings({ reduceMotion: 1 })?.reduceMotion).toBe(false);
  });

  it('保存后重开读回，且不动其它字段', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const first = createSettings(platform);
    await first.load();
    await first.save({ theme: 'dark' });
    await first.save({ onboardingCompleted: true, uiStyle: 'minimal' });
    const loaded = await createSettings(platform).load();
    expect(loaded.onboardingCompleted).toBe(true);
    expect(loaded.uiStyle).toBe('minimal');
    expect(loaded.theme).toBe('dark');
  });
});
```

（`createMemoryPlatform` 的路径拼接方式以测试文件里现有用例为准；若 `dataDir` 拼出来不是 `/app/settings.json`，改用 `createSettings(platform).path`。）

- [ ] **Step 2: 运行确认失败**

Run: `corepack pnpm --filter @tpr/core test -- settings`
Expected: FAIL，字段为 `undefined`。

- [ ] **Step 3: 实现**

- `AppSettings` 加 `/** 新手引导是否已完成或跳过；老用户的设置文件缺此字段时视为 true */ onboardingCompleted: boolean;`
- `DEFAULT_SETTINGS` 加 `onboardingCompleted: false`
- `parseSettings`：`onboardingCompleted: typeof raw.onboardingCompleted === 'boolean' ? raw.onboardingCompleted : true`
- `sanitize`：`onboardingCompleted: input.onboardingCompleted === true`——注意 `sanitize` 的输入已经过 `parseSettings` 或来自合并结果，必为布尔值
- `uiStyle`：仿照现有 `asPalette` 写 `asUiStyle(value: unknown): UiStyleId`，`parseSettings` 与 `sanitize` 都用它
- `reduceMotion`：`parseSettings` 中 `raw.reduceMotion === true`；`sanitize` 中 `input.reduceMotion === true`
- 从 settings 的导出入口导出 `UiStyleId`、`UI_STYLES`
- `read()` 中读失败、JSON 不合法、字段不合法三个分支返回 `{ ...DEFAULT_SETTINGS, onboardingCompleted: true }`；文件不存在分支不变
- `reset()` 不变（重置后回到「新安装」状态；书库非空时也不会自动弹，见 Task 6）

- [ ] **Step 4: 运行确认通过 + 全量**

Run: `corepack pnpm --filter @tpr/core test`、`corepack pnpm typecheck`、`corepack pnpm test`
Expected: PASS。先 `grep -rn "parseSettings({})\|toEqual(DEFAULT_SETTINGS)" packages apps` 确认没有别的用例假设「空对象解析结果等于默认值」；若有，按新语义更新并在提交说明里写明。

- [ ] **Step 5: Commit + tag**

```bash
git add packages/core/src/settings/index.ts packages/core/test/settings.test.ts
git commit -m "feat(settings): 新增 onboardingCompleted、uiStyle、reduceMotion 设置项"
git tag checkpoint/frontend-refresh/task-2
```

---

### Task 3: 三套风格 token、动效 token、基础组件与图标

**Files:**
- Create: `packages/ui/src/themes/paper.css`、`minimal.css`、`night.css`、`packages/ui/src/motion.css`
- Modify: `packages/ui/src/styles.css`
- Modify: `packages/ui/src/components/Panel.tsx`、`Button.tsx`、`SectionHeading.tsx`、`EmptyState.tsx`
- Create: `packages/ui/src/components/PageHeader.tsx`、`packages/ui/src/components/Skeleton.tsx`、`packages/ui/src/icons/index.tsx`
- Modify: `packages/ui/src/index.ts`
- Modify: `apps/desktop/index.html`、`apps/desktop/src/settings/SettingsProvider.tsx`，并修改 `apps/desktop/src/main.tsx`，新增 `apps/desktop/src/settings/appearance.ts`
- Test: `apps/desktop/test/page-header.test.ts`、`packages/ui/test/tokens.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `decision.md`；Task 2 的 `uiStyle`、`reduceMotion`
- Produces:
  - 每种组合必须定义的变量：现有语义变量（以 `styles.css` 当前列表为准，`--background` 到 `--radius`）+ 新增 `--primary-foreground --shadow-card --border-width --font-heading --dur-fast --dur-base --dur-slow --ease-out --ease-in`
  - `<html>` 属性：`data-style="paper|minimal|night"`、`data-palette`（已有）、`class="dark"`（已有）、`data-motion="reduced"`（应用内 `reduceMotion` 为 true 时。系统偏好由 CSS 和路由动效判断直接读取）
  - `export interface PageHeaderProps { title: string; description?: string; actions?: ReactNode }`、`export function PageHeader(props: PageHeaderProps): JSX.Element`
  - `export function Skeleton(props: { className?: string; lines?: number }): JSX.Element`（`aria-hidden="true"`，微光用 `.tpr-shimmer`）
  - `export interface IconProps { className?: string; title?: string }`；图标 `IconHome IconLibrary IconSearch IconStar IconLayers IconHeart IconHistory IconDownload IconPencil IconMerge IconBook IconUsers IconSettings IconCompass IconChevronLeft IconX`（`viewBox="0 0 24 24"`、`fill="none"`、`stroke="currentColor"`、`strokeWidth={1.5}`；无 `title` 时 `aria-hidden="true"`，有 `title` 时 `role="img"` 并渲染 `<title>`）
  - CSS 类：`.tpr-heading`、`.tpr-sidebar`、`.tpr-tour-mask`、`.tpr-tour-spotlight`、`.tpr-stagger`、`.tpr-shimmer`、`.tpr-pressable`

- [ ] **Step 1: 写失败测试**

`apps/desktop/test/page-header.test.ts`

```ts
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { IconHome, PageHeader, Skeleton } from '@tpr/ui';

describe('PageHeader', () => {
  it('渲染标题、说明与操作区', () => {
    const html = renderToStaticMarkup(
      createElement(PageHeader, { title: '文章库', description: '全部作品', actions: 'X' }),
    );
    expect(html).toContain('<h1');
    expect(html).toContain('tpr-heading');
    expect(html).toContain('全部作品');
    expect(html).toContain('X');
  });

  it('没有说明时不渲染空段落', () => {
    expect(renderToStaticMarkup(createElement(PageHeader, { title: '收藏' }))).not.toContain('<p');
  });
});

describe('图标与骨架屏', () => {
  it('图标无 title 时对读屏隐藏，有 title 时带 <title>', () => {
    expect(renderToStaticMarkup(createElement(IconHome))).toContain('aria-hidden="true"');
    expect(renderToStaticMarkup(createElement(IconHome, { title: '首页' }))).toContain('<title>首页</title>');
  });

  it('骨架屏按 lines 渲染行数且对读屏隐藏', () => {
    const html = renderToStaticMarkup(createElement(Skeleton, { lines: 3 }));
    expect(html).toContain('aria-hidden="true"');
    expect(html.match(/tpr-shimmer/g)).toHaveLength(3);
  });
});
```

`packages/ui/test/tokens.test.ts`（读 CSS 文本，模拟层叠，逐组合检查）

```ts
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const STYLES = ['paper', 'minimal', 'night'] as const;
const PALETTES = ['peach', 'bamboo', 'moon', 'scarlet', 'ink'] as const;
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const css = [...STYLES.map((s) => read(`../src/themes/${s}.css`)), read('../src/motion.css')].join('\n');

// 只解析平铺规则；@media 里的覆盖由最后一个用例单独检查
type Rule = { conds: string[]; vars: Record<string, string> };
const flat = css.replace(/@media[^{]+\{[\s\S]*?\}\s*\}/g, '');
const rules: Rule[] = [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, sel, body]) =>
  sel.split(',').map((one) => ({
    conds: one.match(/\[data-[\w-]+='[\w-]+'\]|\.dark/g) ?? [],
    vars: Object.fromEntries([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()])),
  })),
);

function resolve(style: string, palette: string, dark: boolean): Record<string, string> {
  const active = new Set([`[data-style='${style}']`, `[data-palette='${palette}']`, ...(dark ? ['.dark'] : [])]);
  const hit = rules.filter((r) => r.conds.length > 0 && !r.conds.includes("[data-motion='reduced']") && r.conds.every((c) => active.has(c)));
  return Object.assign({}, ...hit.map((r) => r.vars));
}

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
};

const COLOR_VARS = ['--background', '--foreground', '--surface', '--muted-foreground', '--primary', '--primary-foreground'];
const OTHER_VARS = ['--radius', '--font-heading', '--dur-fast', '--dur-base', '--dur-slow', '--ease-out', '--ease-in'];

describe.each(STYLES)('风格 %s', (style) => {
  describe.each(PALETTES)('配色 %s', (palette) => {
    it.each([false, true])('dark=%s：变量齐全且对比度达标', (dark) => {
      const v = resolve(style, palette, dark);
      for (const name of [...COLOR_VARS, ...OTHER_VARS]) expect(v[name], name).toBeDefined();
      for (const name of COLOR_VARS) expect(v[name], name).toMatch(/^#[0-9a-f]{6}$/i);
      expect(contrast(v['--foreground'], v['--background'])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(v['--foreground'], v['--surface'])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(v['--muted-foreground'], v['--background'])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(v['--primary-foreground'], v['--primary'])).toBeGreaterThanOrEqual(4.5);
    });
  });
});

describe('减少动效', () => {
  it('data-motion=reduced 与系统偏好都把位移类时长压到 0', () => {
    expect(css).toMatch(/\[data-motion='reduced'\][^{]*\{[^}]*--dur-slow:\s*0ms/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
  });
});
```

上面的解析器只认本计划规定的写法：属性选择器 + `.dark`、变量写在不嵌套的规则里。CSS 要配合它写，不用嵌套或 `:is()`。如果 `scripts/check-boundaries.mjs` 也会扫 `packages/ui/test` 并拒绝 `node:fs`，把这个测试移到 `apps/desktop/test/tokens.test.ts`。

组件的静态渲染测试使用桌面包已有的 `react-dom`。主题 token 的测试留在 UI 包。

- [ ] **Step 2: 运行确认失败**

Run: `corepack pnpm --filter @tpr/ui test` 与 `corepack pnpm --filter @tpr/desktop test page-header`。
Expected: FAIL，未导出、主题文件不存在。

- [ ] **Step 3: 落地 token 与组件**

- 三个主题文件：每个文件先写风格层 `[data-style='x'] { 中性色、形状、字体、动效 }` 与 `[data-style='x'].dark { 深色中性色 }`，再写 10 个配色块 `[data-style='x'][data-palette='y']` 与 `[data-style='x'][data-palette='y'].dark`。数值照抄 `decision.md`。
- `motion.css`：keyframes（`tpr-fade-in tpr-fade-out tpr-rise-in tpr-pop-in tpr-pop-out tpr-star-bounce tpr-shimmer`）、`.tpr-stagger > *`（`animation: tpr-rise-in var(--dur-base) var(--ease-out) both; animation-delay: calc(var(--i, 0) * 16ms)`）、`.tpr-pressable:active { transform: scale(0.97) }`、view-transition 规则（Task 8 使用，先写好）；最后是 `[data-motion='reduced']` 与 `@media (prefers-reduced-motion: reduce)` 两段覆盖：`--dur-slow: 0ms; --dur-base: 0ms; --dur-fast: 120ms`，针对导航、卡片和按钮显式移除 `transform`，同时禁用 `animation-delay`、`tpr-shimmer`、`tpr-star-bounce` 和进度补间。浮层可使用独立的淡入淡出时长，最高 120ms。
- `styles.css`：保留 `@custom-variant dark`、Tailwind `@theme` 映射、壁纸层；`@import` 三个主题文件和 `motion.css`；删除旧的 `:root` 配色块和 `html` 上的径向渐变；Tailwind 映射里补上新增变量（`--color-primary-foreground`、`--font-heading` 等）。
- `apps/desktop/index.html`：`<html data-style="paper" data-palette="peach">`，避免启动时闪一下无样式状态。
- `SettingsProvider.tsx`：在现有 `classList.toggle('dark', …)` 旁边加 `root.dataset.style = settings.uiStyle`；`reduceMotion` 为 true 时 `root.dataset.motion = 'reduced'`，否则删除该属性。将属性更新提取为 `applyAppearance(settings: AppSettings): void`，并在 `main.tsx` 挂载 React 前调用。首次挂载前等待 `services.settings.load()` 并将结果传入 `SettingsProvider` 作为初始值。若读取抛错，使用默认外观启动，并抑制本会话自动引导。
- 基础组件只改 className（圆角、阴影、边框都改用变量），不改 props；`Button` 加 `tpr-pressable`。
- 新组件与图标按接口实现并导出。

- [ ] **Step 4: 运行确认通过 + 目视**

Run: `corepack pnpm --filter @tpr/ui test`、`corepack pnpm typecheck`、`node scripts/check-boundaries.mjs`。
目视：改动前先在 `master` worktree 截一套 `before-*.png` 作为对照。`corepack pnpm dev:web` 打开 `http://localhost:1420`，用开发者工具改 `<html>` 的 `data-style`，三种风格各看首页、文章页、设置页（桃夭浅色、墨染深色），对照样稿。截图存 `docs/screenshots/frontend-refresh/after-task3-<风格>-*.png`。

- [ ] **Step 5: Commit + tag**

```bash
git add packages/ui apps/desktop/index.html apps/desktop/src/main.tsx apps/desktop/src/settings apps/desktop/test/page-header.test.ts docs/screenshots/frontend-refresh
git commit -m "style(ui): 落地三套界面风格与动效 token，新增 PageHeader、Skeleton 与内联图标"
git tag checkpoint/frontend-refresh/task-3
```

---

### Task 4: 分组侧边栏与新外壳

**Files:**
- Create: `apps/desktop/src/shell/nav.ts`、`apps/desktop/src/shell/Sidebar.tsx`
- Create: `apps/desktop/src/onboarding/steps.ts`（只放数据，Task 6 补测试与 link）
- Create: `apps/desktop/src/pages/GuidePage.tsx`（占位：只渲染 `PageHeader title="新手教程"`）
- Modify: `apps/desktop/src/pages/Layout.tsx`、`apps/desktop/src/router.tsx`
- Test: `apps/desktop/test/nav.test.ts`、`apps/desktop/test/sidebar.test.ts`

**Interfaces:**
- Consumes: Task 3 的图标与 CSS 类
- Produces:
  - `export type NavIconId = 'home' | 'library' | 'search' | 'star' | 'layers' | 'heart' | 'history' | 'download' | 'pencil' | 'merge' | 'compass' | 'users' | 'settings'`
  - `export interface NavItem { to: string; label: string; icon: NavIconId; tour?: string }`
  - `export interface NavGroup { id: 'read' | 'mine' | 'manage' | 'other'; label: string; items: NavItem[] }`
  - `export const NAV_GROUPS: readonly NavGroup[]`
  - `export function Sidebar(props: { collapsed: boolean }): JSX.Element`
  - `export type TutorialChapter = 'basic' | 'advanced'`
  - `export interface TutorialStep { id: string; anchor: string | null; title: string; body: string; link?: { to: string; label: string } }`
  - `export const TUTORIAL: Readonly<Record<TutorialChapter, readonly TutorialStep[]>>`（内容照「引导步骤」两张表）

- [ ] **Step 1: 写失败测试** `apps/desktop/test/nav.test.ts`

```ts
import { describe, expect, it } from 'vitest';
import { TUTORIAL } from '../src/onboarding/steps.js';
import { NAV_GROUPS } from '../src/shell/nav.js';

const ROUTES = [
  '/', '/articles', '/search', '/featured/short', '/featured/series', '/favorites',
  '/reading', '/import', '/editor', '/merge', '/guide', '/credits', '/settings',
];

describe('导航分组', () => {
  it('分四组', () => {
    expect(NAV_GROUPS.map((g) => g.label)).toEqual(['阅读', '我的', '创作与管理', '其他']);
  });

  it('覆盖全部顶层路由且不重复', () => {
    const paths = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.to));
    expect(new Set(paths).size).toBe(paths.length);
    expect([...paths].sort()).toEqual([...ROUTES].sort());
  });

  it('两章引导引用的锚点都在导航里', () => {
    const tours = new Set(NAV_GROUPS.flatMap((g) => g.items.map((i) => i.tour)).filter(Boolean));
    for (const step of [...TUTORIAL.basic, ...TUTORIAL.advanced]) {
      if (step.anchor !== null) expect(tours.has(step.anchor)).toBe(true);
    }
  });
});
```

`ROUTES` 写之前先对照 `apps/desktop/src/router.tsx` 的真实路径（尤其精选两页与足迹页），以路由文件为准。

`apps/desktop/test/sidebar.test.ts`：用 `createMemoryRouter` + `RouterProvider` 包住 `Sidebar`，`renderToStaticMarkup` 后断言含 `aria-label="主导航"`、四个分组标题、`data-tour="nav-import"` 与 `data-tour="nav-merge"`；`collapsed: true` 时文字标签带 `sr-only` 而不是被删除。

- [ ] **Step 2: 运行确认失败**

Run: `corepack pnpm --filter @tpr/desktop test -- nav sidebar`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

- `nav.ts`：分组照「设计决策 2」；`tour` 值：首页 `nav-home`、文章库 `nav-articles`、收藏 `nav-favorites`、导入 `nav-import`、编辑器 `nav-editor`、合并 `nav-merge`、新手教程 `nav-guide`、设置 `nav-settings`。
- `Sidebar.tsx`：`<nav aria-label="主导航">`，每组小标题 + `NavLink` 列表，选中态与配色按 `decision.md`。
- `Layout.tsx`：左侧 `Sidebar`（`sticky top-0 h-screen`），右侧顶栏只留返回按钮、当前页名、版本徽章；删除副标题、平台 chip、页脚。窄栏用 `window.matchMedia('(max-width: 1023px)')` 监听。`WallpaperLayer`、`DatabaseUpdateBanner`、`ProgressOverlay`、`Suspense` 保持原有挂载方式。
- `router.tsx`：加懒加载 `{ path: 'guide', … }` 指向占位 `GuidePage`。

- [ ] **Step 4: 运行确认通过 + 目视**

Run: `corepack pnpm --filter @tpr/desktop test`、`corepack pnpm typecheck`。`dev:web` 下把窗口从 1400px 拖到 800px，确认窄栏切换、选中态、返回按钮正常，壁纸仍在内容下方。

- [ ] **Step 5: Commit + tag**

```bash
git add apps/desktop/src/shell apps/desktop/src/onboarding/steps.ts apps/desktop/src/pages/Layout.tsx apps/desktop/src/pages/GuidePage.tsx apps/desktop/src/router.tsx apps/desktop/test/nav.test.ts apps/desktop/test/sidebar.test.ts
git commit -m "feat(shell): 顶部平铺导航改为分组侧边栏，精简顶栏"
git tag checkpoint/frontend-refresh/task-4
```

---

### Task 5: 页面清理、空书库首页与风格选择

**Files:**
- Create: `apps/desktop/src/components/HomeEmptyState.tsx`、`apps/desktop/src/components/StylePicker.tsx`
- Modify: `apps/desktop/src/pages/HomePage.tsx`、`SettingsPage.tsx`（「关于」约 L981、「当前数据库」约 L1034，顶部加分区目录）
- Modify: `ArticlesPage.tsx SearchPage.tsx FeaturedPage.tsx FavoritesPage.tsx ReadingPage.tsx ImportPage.tsx MergePage.tsx CreditsPage.tsx SeriesPage.tsx ArticlePage.tsx`（均在 `apps/desktop/src/pages/`）
- Test: `apps/desktop/test/home-empty.test.ts`、`apps/desktop/test/style-picker.test.ts`

**Interfaces:**
- Consumes: `PageHeader`（Task 3）
- Produces:
  - `export function HomeEmptyState(props: { busy: boolean; onDownload(): void; onPick(): void; onFiles(files: File[]): void }): JSX.Element`
  - `export function StylePicker(props: { value: UiStyleId; palette: PaletteId; dark: boolean; onChange(style: UiStyleId): void }): JSX.Element`（`role="radiogroup"`，三张卡片各为 `role="radio"`；每张卡片自身带 `data-style`、`data-palette` 和 `dark` 类，局部渲染一个迷你侧边栏 + 卡片作为预览）

- [ ] **Step 1: 写失败测试** `apps/desktop/test/home-empty.test.ts`

```ts
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HomeEmptyState } from '../src/components/HomeEmptyState.js';

const noop = () => undefined;
const render = (busy: boolean) =>
  renderToStaticMarkup(
    createElement(HomeEmptyState, { busy, onDownload: noop, onPick: noop, onFiles: noop }),
  );

describe('首页空状态', () => {
  it('先给在线下载，再给本地导入', () => {
    const html = render(false);
    const download = html.indexOf('下载官方数据库');
    expect(download).toBeGreaterThan(-1);
    expect(html.indexOf('选择本地 .tpr 文件')).toBeGreaterThan(download);
  });

  it('忙碌时两个按钮都禁用', () => {
    expect(render(true).match(/disabled=""/g)?.length).toBeGreaterThanOrEqual(2);
  });
});
```

`apps/desktop/test/style-picker.test.ts`

```ts
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StylePicker } from '../src/components/StylePicker.js';

describe('界面风格选择', () => {
  const html = renderToStaticMarkup(
    createElement(StylePicker, { value: 'night', palette: 'ink', dark: true, onChange: () => undefined }),
  );

  it('三个选项，按纸本、极简、夜色排列', () => {
    expect(html).toContain('role="radiogroup"');
    const order = ['纸本书斋', '极简现代', '幻想夜色'].map((t) => html.indexOf(t));
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('只有当前值被选中，三张预览都带当前配色', () => {
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-checked="true"[^>]*data-style="night"|data-style="night"[^>]*aria-checked="true"/);
    expect(html.match(/data-palette="ink"/g)).toHaveLength(3);
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `corepack pnpm --filter @tpr/desktop test -- home-empty`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `HomeEmptyState`：标题「书库还是空的」，主按钮「下载官方数据库」，次按钮「选择本地 .tpr 文件」，下面保留 `DropZone`。`onDownload` 的实现：先看 `ImportPage` 的「下载并导入」是否已有可复用的函数；有就复用，没有就 `navigate('/import')`，不在首页复制一份下载逻辑。在提交说明里写明选了哪种。
- `HomePage`：已有阅读足迹时优先展示「继续阅读」，复用足迹页的最近记录和原有跳转。去掉 `databaseId · v · schema` 一行，改为「更新于 YYYY-MM-DD」；最近文章行去掉文章 id；删除页底「去搜索 →」。
- `SettingsPage`：「外观」分区最上面放 `StylePicker`（`onChange` 调 `save({ uiStyle })`），旁边加「减少动效」开关（说明：「关闭页面切换、列表淡入等动画；系统已开启『减少动态效果』时会自动生效」）；顶部加分区目录（外观、阅读排版、壁纸、屏蔽标签、数据库源、程序更新、关于），点击 `scrollIntoView`；「关于」加数据目录、平台类型、「重新查看新手教程」按钮（本任务先跳 `/guide`，Task 7 改为直接播放）；「当前数据库」加 `databaseId` 与 `schemaVersion`。
- 其余页面：顶部标题区换成 `PageHeader`，根容器统一 `flex flex-col gap-6`，不动数据流与交互。

- [ ] **Step 4: 运行确认通过 + 目视**

Run: `corepack pnpm --filter @tpr/desktop test`、`corepack pnpm typecheck`。`dev:web` 下逐页点一遍，确认标题统一、没有内容丢失。空库状态在浏览器预览（内存平台）里复现，不要为此动真实数据目录。

- [ ] **Step 5: Commit + tag**

```bash
git add apps/desktop/src/pages apps/desktop/src/components/HomeEmptyState.tsx apps/desktop/src/components/StylePicker.tsx apps/desktop/test/home-empty.test.ts apps/desktop/test/style-picker.test.ts
git commit -m "style(pages): 统一页面标题，隐藏技术信息，改进空库首页，设置页加风格选择"
git tag checkpoint/frontend-refresh/task-5
```

---

### Task 6: 引导状态机、自动弹出判断与定位

**Files:**
- Modify: `apps/desktop/src/onboarding/steps.ts`（补 `link`）
- Create: `apps/desktop/src/onboarding/tour.ts`、`apps/desktop/src/onboarding/anchor.ts`
- Test: `apps/desktop/test/tour.test.ts`、`apps/desktop/test/anchor.test.ts`

**Interfaces:**
- Consumes: `TUTORIAL`（Task 4）、`LibraryStatus`（`apps/desktop/src/library/useLibrary.ts:19`）
- Produces:
  - `export type TourState = { open: false } | { open: true; chapter: TutorialChapter; index: number }`
  - `export type TourAction = { type: 'start'; chapter: TutorialChapter } | { type: 'next' } | { type: 'prev' } | { type: 'close' }`
  - `export function tourReducer(state: TourState, action: TourAction): TourState`（章节长度从 `TUTORIAL` 取）
  - `export interface AutoStartInput { settingsReady: boolean; onboardingCompleted: boolean; libraryStatus: LibraryStatus; dismissedThisSession: boolean }`
  - `export function shouldAutoStart(input: AutoStartInput): boolean`
  - `export interface Rect { top: number; left: number; width: number; height: number }`
  - `export interface Placement { highlight: Rect | null; card: { top: number; left: number }; centered: boolean }`
  - `export function placeCard(anchor: Rect | null, viewport: { width: number; height: number }, card: { width: number; height: number }): Placement`

- [ ] **Step 1: 写失败测试** `apps/desktop/test/tour.test.ts`

```ts
import { describe, expect, it } from 'vitest';
import { TUTORIAL } from '../src/onboarding/steps.js';
import { shouldAutoStart, tourReducer } from '../src/onboarding/tour.js';

const closed = { open: false } as const;
const lastBasic = TUTORIAL.basic.length - 1;

describe('引导状态机', () => {
  it('两章长度：基础 6 步、进阶 3 步', () => {
    expect(TUTORIAL.basic).toHaveLength(6);
    expect(TUTORIAL.advanced).toHaveLength(3);
  });

  it('start 进入指定章节第 0 步', () => {
    expect(tourReducer(closed, { type: 'start', chapter: 'advanced' })).toEqual({
      open: true, chapter: 'advanced', index: 0,
    });
  });

  it('章节最后一步 next 关闭', () => {
    expect(tourReducer({ open: true, chapter: 'basic', index: lastBasic }, { type: 'next' })).toEqual(closed);
  });

  it('第 0 步 prev 停在原地', () => {
    const s = { open: true, chapter: 'basic', index: 0 } as const;
    expect(tourReducer(s, { type: 'prev' })).toEqual(s);
  });

  it('关闭状态下 next / prev 不变', () => {
    expect(tourReducer(closed, { type: 'next' })).toBe(closed);
    expect(tourReducer(closed, { type: 'prev' })).toBe(closed);
  });
});

describe('自动弹出', () => {
  const base = {
    settingsReady: true, onboardingCompleted: false,
    libraryStatus: 'empty', dismissedThisSession: false,
  } as const;

  it('新用户：设置就绪、未完成、书库为空 → 弹出', () => {
    expect(shouldAutoStart(base)).toBe(true);
  });
  it('设置未就绪不弹', () => {
    expect(shouldAutoStart({ ...base, settingsReady: false })).toBe(false);
  });
  it('书库还在加载不弹', () => {
    expect(shouldAutoStart({ ...base, libraryStatus: 'loading' })).toBe(false);
  });
  it('书库已有数据（老用户，即使没有设置文件）不弹', () => {
    expect(shouldAutoStart({ ...base, libraryStatus: 'ready' })).toBe(false);
  });
  it('已完成不弹', () => {
    expect(shouldAutoStart({ ...base, onboardingCompleted: true })).toBe(false);
  });
  it('本次会话关过（例如保存失败）不再弹', () => {
    expect(shouldAutoStart({ ...base, dismissedThisSession: true })).toBe(false);
  });
});
```

`apps/desktop/test/anchor.test.ts`

```ts
import { describe, expect, it } from 'vitest';
import { placeCard } from '../src/onboarding/anchor.js';

const viewport = { width: 1200, height: 800 };
const card = { width: 320, height: 180 };

describe('引导卡片定位', () => {
  it('没有锚点时居中', () => {
    expect(placeCard(null, viewport, card)).toEqual({
      highlight: null, card: { top: 310, left: 440 }, centered: true,
    });
  });

  it('锚点宽或高为 0（被隐藏）时按没有锚点处理', () => {
    expect(placeCard({ top: 0, left: 0, width: 0, height: 0 }, viewport, card).centered).toBe(true);
  });

  it('侧边栏条目：卡片在锚点右侧 12px，高亮框外扩 4px', () => {
    const p = placeCard({ top: 200, left: 8, width: 200, height: 36 }, viewport, card);
    expect(p.highlight).toEqual({ top: 196, left: 4, width: 208, height: 44 });
    expect(p.card).toEqual({ top: 200, left: 220 });
  });

  it('靠近底部时卡片上移，不超出视口', () => {
    const p = placeCard({ top: 760, left: 8, width: 200, height: 36 }, viewport, card);
    expect(p.card.top + card.height).toBeLessThanOrEqual(viewport.height - 12);
  });

  it('右侧放不下时放到锚点下方', () => {
    const p = placeCard({ top: 100, left: 1000, width: 180, height: 36 }, viewport, card);
    expect(p.card.top).toBe(100 + 36 + 12);
    expect(p.card.left + card.width).toBeLessThanOrEqual(viewport.width - 12);
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `corepack pnpm --filter @tpr/desktop test -- tour anchor`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

- `tourReducer`：`close` 永远返回 `{ open: false }`；关闭状态只响应 `start`；`next` 到章末关闭；`prev` 下限 0。
- `shouldAutoStart`：`settingsReady && !onboardingCompleted && libraryStatus === 'empty' && !dismissedThisSession`。
- `placeCard`：锚点为空或宽高为 0 → 居中取整；否则高亮框外扩 4px；卡片优先放右侧（`left = anchor.left + anchor.width + 12`，`top = anchor.top`），右侧放不下改放下方（`top = anchor.top + anchor.height + 12`，`left = anchor.left`）；最后把 `top`、`left` 夹到 `[12, 视口 − 卡片 − 12]`。
- `steps.ts`：按两张表补上 `link`。

- [ ] **Step 4: 运行确认通过**

Run: `corepack pnpm --filter @tpr/desktop test`
Expected: PASS。

- [ ] **Step 5: Commit + tag**

```bash
git add apps/desktop/src/onboarding apps/desktop/test/tour.test.ts apps/desktop/test/anchor.test.ts
git commit -m "feat(onboarding): 两章引导状态机、自动弹出判断与卡片定位"
git tag checkpoint/frontend-refresh/task-6
```

---

### Task 7: 引导浮层、教程页与入口接线

**Files:**
- Create: `apps/desktop/src/onboarding/OnboardingProvider.tsx`、`apps/desktop/src/onboarding/TourOverlay.tsx`
- Modify: `apps/desktop/src/pages/GuidePage.tsx`、`apps/desktop/src/pages/Layout.tsx`、`apps/desktop/src/pages/SettingsPage.tsx`
- Test: `apps/desktop/test/tour-overlay.test.ts`、`apps/desktop/test/guide-page.test.ts`

**Interfaces:**
- Consumes: Task 6 全部导出；`useSettingsContext()` 的 `settings.onboardingCompleted`、`ready`、`save`；`useLibraryContext().status`
- Produces:
  - `export interface OnboardingState { tour: TourState; start(chapter?: TutorialChapter): void; next(): void; prev(): void; finish(): void }`（`start` 默认 `'basic'`）
  - `export function useOnboarding(): OnboardingState`
  - `export interface TourOverlayProps { tour: TourState; step: TutorialStep | null; total: number; placement: Placement; onNext(): void; onPrev(): void; onClose(): void; onContinueAdvanced(): void }`
  - `export function TourOverlay(props: TourOverlayProps): JSX.Element | null`（纯 props；锚点查询与 resize 监听在 Provider 里）
  - `export function GuideContent(props: { onReplay(chapter: TutorialChapter): void }): JSX.Element`（从 `GuidePage.tsx` 导出，便于测试）

- [ ] **Step 1: 写失败测试**

`apps/desktop/test/tour-overlay.test.ts`

```ts
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TUTORIAL } from '../src/onboarding/steps.js';
import { TourOverlay } from '../src/onboarding/TourOverlay.js';

const noop = () => undefined;
const centered = { highlight: null, card: { top: 0, left: 0 }, centered: true };
const props = (chapter: 'basic' | 'advanced', index: number) => ({
  tour: { open: true, chapter, index } as const,
  step: TUTORIAL[chapter][index]!,
  total: TUTORIAL[chapter].length,
  placement: centered,
  onNext: noop, onPrev: noop, onClose: noop, onContinueAdvanced: noop,
});

describe('引导浮层', () => {
  it('关闭时不渲染', () => {
    const html = renderToStaticMarkup(
      createElement(TourOverlay, { ...props('basic', 0), tour: { open: false }, step: null }),
    );
    expect(html).toBe('');
  });

  it('第一步：对话框语义、进度、跳过，没有上一步', () => {
    const html = renderToStaticMarkup(createElement(TourOverlay, props('basic', 0)));
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('1 / 6');
    expect(html).toContain('跳过');
    expect(html).not.toContain('上一步');
  });

  it('基础章最后一步：开始使用 + 继续了解进阶功能', () => {
    const html = renderToStaticMarkup(createElement(TourOverlay, props('basic', 5)));
    expect(html).toContain('开始使用');
    expect(html).toContain('继续了解进阶功能');
  });

  it('进阶章最后一步没有「继续了解进阶功能」', () => {
    const html = renderToStaticMarkup(createElement(TourOverlay, props('advanced', 2)));
    expect(html).toContain('3 / 3');
    expect(html).not.toContain('继续了解进阶功能');
  });
});
```

`apps/desktop/test/guide-page.test.ts`：在 `createMemoryRouter` 中渲染 `GuideContent`，断言 9 个 `<h3>` 依次是两章步骤标题；有「基础」「进阶功能」两个 `<h2>`；有两个「重新播放」按钮（分别对应两章）；含 `href="#/import"` 和 `href="#/merge"`。

- [ ] **Step 2: 运行确认失败**

Run: `corepack pnpm --filter @tpr/desktop test -- tour-overlay guide-page`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `OnboardingProvider`（在 `Layout` 内挂载，因为要用 `useNavigate` 和侧边栏锚点）：
  - `useReducer(tourReducer)`；`dismissedThisSession` 用 `useRef`。
  - `useEffect`：`shouldAutoStart({ settingsReady: ready, onboardingCompleted, libraryStatus: status, dismissedThisSession })` 为真时 `start('basic')`。
  - `finish()`：`dismissed.current = true`，关闭；若 `onboardingCompleted` 仍为 `false`，`void save({ onboardingCompleted: true }).catch((e) => console.warn('[onboarding] 保存失败', e))`。完成、跳过、Esc 都走它；重播时完成也走它（已为 true 就不再写文件）。
  - 「继续了解进阶功能」：先 `finish()` 的保存部分，再 `start('advanced')`。
  - 步骤变化与窗口 `resize` 时用 `document.querySelector('[data-tour="…"]')?.getBoundingClientRect()` 交给 `placeCard`。
- `TourOverlay`：`.tpr-tour-mask` 遮罩；有 `highlight` 时画 `.tpr-tour-spotlight` 镂空框；卡片含标题（`id` 供 `aria-labelledby`）、正文、`index+1 / total`、「跳过」「上一步」「下一步 / 开始使用」，基础章末尾多一个「继续了解进阶功能」。打开后聚焦主按钮，近景高亮仅作视觉提示。浮层打开时将背景设为 `inert`，在卡片内循环 Tab 和 Shift+Tab。`keydown` 处理 Esc / ← / →。关闭后恢复到触发按钮，自动启动时回到主内容标题。
- `GuidePage`：`PageHeader title="新手教程"`；两段 `<h2>`「基础」「进阶功能」，各带「重新播放」按钮；每步一个 `<h3>` + 正文 + 「去看看 →」；末尾链接 GitHub README 的完整说明。
- `SettingsPage` 的「重新查看新手教程」改为 `start('basic')`。

- [ ] **Step 4: 运行确认通过 + 手动场景**

Run: `corepack pnpm --filter @tpr/desktop test`、`corepack pnpm typecheck`。在 `dev:web`（内存平台，每次刷新即全新状态）下逐条走：

1. 刷新 → 书库空、无设置 → 引导自动出现；走完基础章，点「继续了解进阶功能」→ 进阶章 3 步 → 结束。
2. 刷新后重来，第 2 步点「跳过」→ 在同一会话里切页不再弹出。
3. 窗口 900px（窄栏）→ 高亮框仍框住图标；600px → 卡片不出视口。
4. 侧边栏「新手教程」→ 两个「重新播放」都能播对应章节；设置页按钮也能播。
5. 只用键盘打开教程，检查焦点进入浮层，Tab 和 Shift+Tab 在浮层内循环，←/→ 翻步，Esc 关闭且焦点回到教程入口。

真实桌面端的「老用户不弹 / 新用户弹一次」放到 Task 9 验证。引导浮层的动画（淡入、高亮框移动）在 Task 8 加。

- [ ] **Step 5: Commit + tag**

```bash
git add apps/desktop/src/onboarding apps/desktop/src/pages/GuidePage.tsx apps/desktop/src/pages/Layout.tsx apps/desktop/src/pages/SettingsPage.tsx apps/desktop/test/tour-overlay.test.ts apps/desktop/test/guide-page.test.ts
git commit -m "feat(onboarding): 引导浮层（基础 + 进阶两章）与新手教程页"
git tag checkpoint/frontend-refresh/task-7
```

---

### Task 8: 动效

**Files:**
- Create: `apps/desktop/src/motion/viewTransition.ts`、`stagger.ts`、`presence.ts`、`useDelayedFlag.ts`
- Modify: `apps/desktop/src/shell/Sidebar.tsx`（`viewTransition` 导航、选中指示块、收起过渡）、`apps/desktop/src/pages/Layout.tsx`（主内容区 `view-transition-name: page`；`Suspense` 的 fallback 换成延迟显示的 `Skeleton`）
- Modify: `apps/desktop/src/settings/SettingsProvider.tsx`（风格、配色、明暗变化时交叉淡入）
- Modify: `apps/desktop/src/onboarding/TourOverlay.tsx`、`apps/desktop/src/components/SeriesMetaSyncDialog.tsx`（进入/退出动画）
- Modify: 收藏按钮、导入进度浮层、数据库更新横幅所在文件（开工时用 grep 定位；星标弹跳、横幅滑入、进度条 `scaleX`）
- Modify: `ArticlesPage.tsx`、`FeaturedPage.tsx`、`FavoritesPage.tsx`、`ReadingPage.tsx` 及搜索结果的列表容器（加 `tpr-stagger`）
- Test: `apps/desktop/test/motion.test.ts`

**Interfaces:**
- Consumes: Task 3 的动效 token 与 `motion.css`；Task 2 的 `reduceMotion`
- Produces:
  - `export function prefersReducedMotion(setting: boolean): boolean`（设置为 true，或 `matchMedia('(prefers-reduced-motion: reduce)')` 命中）
  - `export function runViewTransition(update: () => void, options?: { reduced?: boolean; doc?: Pick<Document, 'startViewTransition'> }): void`：`reduced` 为真或 `doc.startViewTransition` 不存在时直接调用 `update`，否则 `doc.startViewTransition(() => flushSync(update))`
  - `export const STAGGER_LIMIT = 12`；`export function staggerStyle(index: number): CSSProperties`：`index < 12` 返回 `{ '--i': index }`，否则 `{ animation: 'none' }`
  - `export type PresenceState = 'hidden' | 'entering' | 'shown' | 'exiting'`；`export function presenceReducer(state: PresenceState, event: 'open' | 'close' | 'animationEnd'): PresenceState`；`export function usePresence(open: boolean): { mounted: boolean; state: PresenceState; onAnimationEnd(): void }`
  - `export function useDelayedFlag(active: boolean, delayMs?: number): boolean`（默认 150ms）

- [ ] **Step 1: 写失败测试** `apps/desktop/test/motion.test.ts`

```ts
import { describe, expect, it, vi } from 'vitest';
import { presenceReducer } from '../src/motion/presence.js';
import { STAGGER_LIMIT, staggerStyle } from '../src/motion/stagger.js';
import { runViewTransition } from '../src/motion/viewTransition.js';

describe('runViewTransition', () => {
  it('环境不支持时直接执行更新', () => {
    const update = vi.fn();
    runViewTransition(update, { doc: {} as never });
    expect(update).toHaveBeenCalledOnce();
  });

  it('减少动效时不调用 startViewTransition', () => {
    const start = vi.fn();
    const update = vi.fn();
    runViewTransition(update, { reduced: true, doc: { startViewTransition: start } as never });
    expect(start).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledOnce();
  });

  it('支持时交给 startViewTransition，并在回调里执行更新', () => {
    const update = vi.fn();
    const start = vi.fn((cb: () => void) => cb());
    runViewTransition(update, { doc: { startViewTransition: start } as never });
    expect(start).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledOnce();
  });
});

describe('列表依次淡入', () => {
  it('前 12 项按序号延迟，之后不动画', () => {
    expect(staggerStyle(0)).toEqual({ '--i': 0 });
    expect(staggerStyle(STAGGER_LIMIT - 1)).toEqual({ '--i': 11 });
    expect(staggerStyle(STAGGER_LIMIT)).toEqual({ animation: 'none' });
  });
});

describe('弹窗出现与消失', () => {
  it('打开 → 进入 → 显示 → 关闭 → 退出 → 隐藏', () => {
    let s = presenceReducer('hidden', 'open');
    expect(s).toBe('entering');
    s = presenceReducer(s, 'animationEnd');
    expect(s).toBe('shown');
    s = presenceReducer(s, 'close');
    expect(s).toBe('exiting');
    expect(presenceReducer(s, 'animationEnd')).toBe('hidden');
  });

  it('退出途中再次打开，回到进入', () => {
    expect(presenceReducer('exiting', 'open')).toBe('entering');
  });

  it('隐藏时关闭、显示时打开都不变', () => {
    expect(presenceReducer('hidden', 'close')).toBe('hidden');
    expect(presenceReducer('shown', 'open')).toBe('shown');
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `corepack pnpm --filter @tpr/desktop test -- motion`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 确认 react-router 8 的 viewTransition 支持**

用 grep 工具在 `node_modules/react-router/dist` 的 `*.d.ts` 里搜 `viewTransition`。
Expected: 检查 `NavLink` 的 `viewTransition?: boolean`。支持时使用路由自带过渡，以页面提交为边界。缺少接口时直接导航。两条路径均遵循减少动效设置。把结论写进提交说明。

- [ ] **Step 4: 实现**

- 工具函数按接口实现。`usePresence`：`open` 变化时派发 `open` / `close`；`mounted = state !== 'hidden'`；元素上挂 `onAnimationEnd`。减少动效下无退出动画时立即卸载。有退出动画时只接受浮层自身的 `animationend`，用清理过的超时作兜底，退出中重新打开要取消旧计时。
- 页面切换：`Layout` 的 `<main>` 设 `view-transition-name: page`；`::view-transition-old(page)` 用 `tpr-fade-out var(--dur-fast) var(--ease-in)`，`::view-transition-new(page)` 用 `tpr-rise-in var(--dur-base) var(--ease-out)`；`::view-transition-old(root), ::view-transition-new(root)` 默认 `animation: none`，侧边栏和壁纸因此不动。
- 侧边栏选中块：选中的 `NavLink` 里渲染 `<span class="tpr-nav-indicator">`，设 `view-transition-name: nav-indicator`（同一时刻只有一个，名字不冲突）。收起/展开用 `transition: width var(--dur-slow) var(--ease-out)`，文字 `opacity` 同步淡出。
- 外观切换：`SettingsProvider` 中，`uiStyle / palette / theme` 变化引起的 DOM 更新包进 `runViewTransition`，过渡期间给 `<html>` 加 `data-vt="appearance"`，让 `motion.css` 只在这时对 `root` 做 `--dur-slow` 的交叉淡入。首次加载设置时不播放。
- 加载：`Suspense` fallback 改为 `useDelayedFlag(true)` 为真时才显示 `Skeleton`；文章库等列表在加载中时同样处理。
- 列表：容器加 `tpr-stagger`，每项 `style={staggerStyle(i)}`，单项时长上限 144ms；翻页或筛选时用列表 `key` 变化重新触发首屏动画，滚动加载的后续项不动画。
- 弹窗、引导浮层：遮罩 `tpr-fade-in` / `tpr-fade-out`，卡片 `tpr-pop-in` / `tpr-pop-out`；引导高亮框改用 `transform: translate(left, top)` + `width/height` 定位，配 `transition: transform var(--dur-slow) var(--ease-out)`（宽高同理）。
- 收藏：从未收藏变为已收藏时给星标播一次 `tpr-star-bounce`。
- 更新横幅 `translateY(-100%) → 0`；进度条改为 `transform: scaleX(p)` + `transform-origin: left`。
- 进入或离开 `/article/:id` 时停用页面 View Transition 与选中块滑动，直接提交路由。

- [ ] **Step 5: 运行确认通过 + 手动检查**

Run: `corepack pnpm --filter @tpr/desktop test`、`corepack pnpm typecheck`。
手动检查在 `dev:web` 和使用 Task 9 独立测试标识启动的 Tauri 窗口各走一遍。

1. 三种风格下点遍侧边栏：页面淡入上移、选中块滑动；侧边栏和壁纸不跟着闪。
2. 设置里切风格、配色、明暗：整屏交叉淡入，没有白闪。
3. 文章库：首屏卡片依次出现，滚动到底不再有动画；开发者工具 Performance 录 5 秒滚动，没有持续的长任务或掉帧。
4. 打开引导：高亮框在步骤间滑动；关闭时卡片缩小淡出后才消失。
5. 分别开启应用内「减少动效」和系统 `prefers-reduced-motion: reduce`。验证按钮按压、导航、骨架、进度条和浮层在两种来源下均停止位移、缩放和循环动画。验证浮层在没有 `animationend` 时也能退出。
6. 读一篇长文：正文区域没有任何动画。

- [ ] **Step 6: Commit + tag**

```bash
git add apps/desktop/src packages/ui/src/motion.css apps/desktop/test/motion.test.ts
git commit -m "feat(motion): 页面切换、侧边栏、列表、弹窗、引导与外观切换动效，支持减少动效"
git tag checkpoint/frontend-refresh/task-8
```

---

### Task 9: 全量验证、桌面测试数据与文档

**Files:**
- Modify: `TohoPR_design.md`（末尾追加「界面重构与新手教程」记录；§13.3 路由表加 `/guide`）
- Modify: `README.md`（「二、界面导航与日常阅读」改为侧边栏分组；「一、快速上手」提到程序内新手教程；导航表里「顶部导航栏」等字样同步改）
- Create: `docs/screenshots/frontend-refresh/after-*.png`

- [ ] **Step 1: 全量校验**

Run: `corepack pnpm check`、`corepack pnpm lint`、`corepack pnpm build:web`
Expected: 全绿；入口 chunk 不明显大于改造前（§13.3 记录约 224 kB）。

- [ ] **Step 2: 升级用户场景**

新建本地临时 Tauri 配置覆盖文件，内容为 `{"identifier":"com.touhou.peachreader.frontendqa"}`，通过 `corepack pnpm --filter @tpr/desktop tauri dev --config <覆盖文件绝对路径>` 启动。先在空测试配置下打开「设置 → 关于」，确认应用数据目录确实以 `com.touhou.peachreader.frontendqa` 结尾，再放入测试文件。若路径仍指向正式版，停止桌面验证并检查覆盖文件是否生效。

关闭测试实例，在已确认的测试目录中放入测试书库及旧版设置样本。重启后核对不自动弹引导、仍能手动重播、明暗和阅读偏好正确。用测试 .tpr 验证导入、导出、收藏、足迹和滚动恢复。截图只用测试内容。

- [ ] **Step 3: 全新用户场景**

使用另一个本地临时标识 `com.touhou.peachreader.frontendqa-clean`，先验证生效的路径，再检查空库启动。分别在干净测试配置中验证「完成」和「跳过」后重启都不再自动弹出，同时可从教程页重播。再验证有库无设置、不合法设置和缺失教程锚点的分支。

- [ ] **Step 4: 截图与文档**

三种风格 × 桃夭浅色、墨染深色，各截首页、文章库、文章详情、设置；另截引导基础章第 2 步、进阶章第 3 步、教程页各一张；录一段 10 秒左右的切页与切风格动效（GIF 或 MP4）。更新 `TohoPR_design.md` 与 `README.md`（「三、个性化与阅读设置」补上「界面风格」和「减少动效」）。

- [ ] **Step 5: Commit + tag，交给用户验收**

```bash
git add TohoPR_design.md README.md docs/screenshots/frontend-refresh
git commit -m "docs: 记录界面重构、动效与新手教程"
git tag checkpoint/frontend-refresh/task-9
```

向用户报告：分支名、各检查点 tag、截图位置、备份目录 `$B`。**合并到 `master`、push、发版都由用户决定后再做**；合并前再打一个 `backup/pre-merge-frontend-refresh` tag 指向当时的 `master`。

---

## 不在本计划内

- `EditorPage.tsx`（3462 行）的拆分与交互重做。
- 多语言（`settings.language` 仍只有 `zh-CN`）。
- 移动端布局（见 `packages/platform/docs/mobile-adaptation.md`）。
- 打包中文衬线字体文件；引入 shadcn / radix / lucide 等库。
- 版本号发布与更新日志（合并后按现有发版流程另做）。
- 页面之间的共享元素动画（例如封面从列表"飞"进详情页）。每个页面都要单独适配，先不做。
- 保留旧版界面作为第四种风格。

## 仍需用户决定的事

1. **Task 1 的三套样稿**：逐套确认或提修改意见。这是视觉落地以确认后的样稿为准。
2. **老用户的默认风格**：计划写的是新老用户默认都用「纸本书斋」。如果希望老用户升级后先保持接近旧版的「极简现代」，改动只在 Task 2 的默认值里。
3. **动效强度**：先按 Task 8 的时长与位移验收，再结合实际录屏调整三套风格的节奏。
