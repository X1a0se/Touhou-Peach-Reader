# 前端重构截图（2026-11-27）

全部截图取自 `corepack pnpm dev:web`（浏览器预览，内存平台）在 1400×900 下的实际渲染，
内容来自合成测试库 `测试书库.tpr`（4 篇文章 / 1 个系列 / 6 个标签 / 2 位作者），不含任何真实数据。

## 风格 × 配色 × 页面

命名规则 `after-{风格}-{配色}-{页面}.png`：

- 风格：`paper` 纸本书斋 / `minimal` 极简现代 / `night` 幻想夜色
- 配色：`peach` 桃夭（浅色）/ `ink` 墨染（深色）
- 页面：`home` 首页 / `articles` 文章库 / `article` 文章详情 / `settings` 设置

共 3 × 2 × 4 = 24 张。

## 新手引导与教程页

| 文件 | 内容 |
|---|---|
| `after-tour-basic-step2.png` | 基础章第 2 步（锚点高亮「导入」） |
| `after-tour-basic-step6.png` | 基础章第 6 步（收尾，可转入进阶章） |
| `after-tour-advanced-step3.png` | 进阶章第 3 步 |
| `after-guide-page.png` | `/guide` 新手教程页 |

## 动效录屏

`after-motion.gif`：约 10 秒，依次切换首页 → 文章库 → 文章详情 → 设置 → 极简现代 → 幻想夜色 →
纸本书斋 + 墨染 + 深色 → 回首页，展示页面切换、列表梯次入场与风格切换的过渡。

> 说明：本次 Tauri 桌面包因本机 MSVC 工具链（VS 18 Insiders，`cl.exe` 报 D8050）无法编译，
> 截图与功能验证改在浏览器预览完成；Tauri 侧未做二进制级回归。
