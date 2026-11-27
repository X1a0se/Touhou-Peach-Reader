# 前端视觉重构：风格决策文档

> 生成物。数值由设计脚本一次算出并通过对比度校验，
> 三套主题 CSS（packages/ui/src/themes/*.css）与样稿 HTML（mockups/*.html）与本文同源。

## 0. 先看样稿

用浏览器打开 docs/design/frontend-refresh/mockups/ 下的三个文件：

| 文件 | 风格 |
| --- | --- |
| mockups/paper.html | 纸本书斋（paper） |
| mockups/minimal.html | 极简现代（minimal） |
| mockups/night.html | 幻想夜色（night） |

每份样稿右下角有控制条，可以当场切换 5 套配色、切深色、关闭动效；三份样稿共用同一套标记结构，
差别全部来自 token —— 这与真实实现一致：换风格只换 html 上的 data-style 一个值。

## 1. 三套风格的定位

| | 纸本书斋 paper | 极简现代 minimal | 幻想夜色 night |
| --- | --- | --- | --- |
| 一句话 | 安静、像在翻书 | 干净、工具感 | 东方 Project 氛围 |
| 底色 | 米白，带一点暖 | 近白 / 近黑，几乎无色偏 | 暖灰底 + 靛蓝字；深色是深靛蓝 |
| 标题字体 | 'Noto Serif SC' 等衬线 | 系统无衬线 | 系统无衬线 |
| 圆角 | 0.25rem（近乎直角） | 0.5rem | 0.625rem |
| 阴影 | 无，用细线分隔 | 极轻 | 深色下有轻微辉光 |
| 动效节奏 | 120ms / 220ms / 320ms | 100ms / 170ms / 240ms | 140ms / 260ms / 380ms |

三套都守同一条纪律：**强调色只出现在选中态和主按钮上**，其余一律中性色。
中文正文一律用系统字体；标题字体只作用于 h1–h3、品牌名与卡片标题，避免大段衬线正文拖慢渲染。

## 2. 配色层（5 套，三风格共用一套色相）

| 配色 | 名称 | 色相 | 性格 |
| --- | --- | --- | --- |
| peach | 桃夭 | 15 | 朱砂红，官方默认 |
| bamboo | 竹青 | 155 | 竹青，安静 |
| moon | 月白 | 245 | 月白，冷 |
| scarlet | 绯红 | 27 | 绯红，更浓 |
| ink | 墨染 | 265 | 墨染，近乎无彩 |

主色值（--primary / --primary-foreground）随风格微调明度，保证在三种底色上都够重、够读：

| 配色 | paper 浅 | paper 深 | minimal 浅 | minimal 深 | night 浅 | night 深 |
| --- | --- | --- | --- | --- | --- | --- |
| 桃夭 | #a93146 / #ff9daa | #a93146 / #ff9daa | #a93146 / #ff9daa |
| 竹青 | #247448 / #91dfad | #247448 / #91dfad | #247448 / #91dfad |
| 月白 | #2e6896 / #95d2ff | #2e6896 / #95d2ff | #2e6896 / #95d2ff |
| 绯红 | #b51f1f / #ff9587 | #b51f1f / #ff9587 | #b51f1f / #ff9587 |
| 墨染 | #262e3d / #c7d1e5 | #262e3d / #c7d1e5 | #262e3d / #c7d1e5 |

## 3. 对比度实测

每一组（3 风格 × 5 配色 × 明暗）都验四项：正文/底、正文/卡片面、弱化文字/底、主按钮文字/主按钮底，
要求全部 ≥ 4.5:1（WCAG AA 正文）。实测最小值：

- 全部 30 组 × 4 项的最小值：**5.64:1**（paper/bamboo/light 按钮）
- 因此没有任何一组需要凑数，三套风格在 5 套配色下都达到 AA。

## 4. 完整 token 表

### 纸本书斋（paper）

| token | 浅色 | 深色 |
| --- | --- | --- |
| --background | undefined | undefined |
| --foreground | undefined | undefined |
| --surface | undefined | undefined |
| --surface-strong | undefined | undefined |
| --muted | undefined | undefined |
| --muted-foreground | undefined | undefined |
| --radius | 0.25rem | 同左 |
| --border-width | 1px | 同左 |
| --font-heading | 'Noto Serif SC', 'Source Han Serif SC', 'Songti SC', 'STSong', 'SimSun', serif | 同左 |
| --shadow-card | none | 深色下略强 |
| --dur-fast / --dur-base / --dur-slow | 120ms / 220ms / 320ms | 同左 |
| --ease-out | cubic-bezier(0.22, 0.61, 0.36, 1) | 同左 |
| --ease-in | cubic-bezier(0.4, 0, 1, 1) | 同左 |

这套中性命名的颜色**不随配色变**：风格管形，配色管色。
每套配色的 5 个 token 见 packages/ui/src/themes/paper.css 里的 10 个配色块。

### 极简现代（minimal）

| token | 浅色 | 深色 |
| --- | --- | --- |
| --background | undefined | undefined |
| --foreground | undefined | undefined |
| --surface | undefined | undefined |
| --surface-strong | undefined | undefined |
| --muted | undefined | undefined |
| --muted-foreground | undefined | undefined |
| --radius | 0.5rem | 同左 |
| --border-width | 1px | 同左 |
| --font-heading | 'Segoe UI', 'Microsoft YaHei UI', 'PingFang SC', system-ui, sans-serif | 同左 |
| --shadow-card | 0 1px 2px rgb(0 0 0 / 0.04) | 深色下略强 |
| --dur-fast / --dur-base / --dur-slow | 100ms / 170ms / 240ms | 同左 |
| --ease-out | cubic-bezier(0.16, 1, 0.3, 1) | 同左 |
| --ease-in | cubic-bezier(0.4, 0, 1, 1) | 同左 |

这套中性命名的颜色**不随配色变**：风格管形，配色管色。
每套配色的 5 个 token 见 packages/ui/src/themes/minimal.css 里的 10 个配色块。

### 幻想夜色（night）

| token | 浅色 | 深色 |
| --- | --- | --- |
| --background | undefined | undefined |
| --foreground | undefined | undefined |
| --surface | undefined | undefined |
| --surface-strong | undefined | undefined |
| --muted | undefined | undefined |
| --muted-foreground | undefined | undefined |
| --radius | 0.625rem | 同左 |
| --border-width | 1px | 同左 |
| --font-heading | 'Segoe UI', 'Microsoft YaHei UI', 'PingFang SC', system-ui, sans-serif | 同左 |
| --shadow-card | 0 0 0 1px rgb(255 255 255 / 0.04), 0 8px 24px -16px rgb(0 0 0 / 0.6) | 深色下略强 |
| --dur-fast / --dur-base / --dur-slow | 140ms / 260ms / 380ms | 同左 |
| --ease-out | cubic-bezier(0.22, 0.61, 0.36, 1) | 同左 |
| --ease-in | cubic-bezier(0.45, 0, 1, 1) | 同左 |

这套中性命名的颜色**不随配色变**：风格管形，配色管色。
每套配色的 5 个 token 见 packages/ui/src/themes/night.css 里的 10 个配色块。

## 5. 形状与尺寸约定

| 项 | 值 |
| --- | --- |
| 侧边栏宽度 | 232px（分组标题 10.5px，条目高 32px） |
| 顶栏高度 | 52px，只放页面标题、搜索与主操作 |
| 按钮高度 | 30px（小号 26px） |
| 主内容左右留白 | 24px，卡片内 18–20px |
| 卡片间距 | 18px（网格 14px） |
| 选中态 | 背景 --accent-soft + 左侧 accent 竖线（night）/ 纯底色（paper、minimal） |

## 6. 动效规范

| 场景 | 时长 | 缓动 | 属性 |
| --- | --- | --- | --- |
| 悬停 / 按下 | --dur-fast | --ease-out | background-color、transform: scale(.98) |
| 展开 / 收起 | --dur-base | --ease-out | transform、opacity |
| 页面切换 | --dur-slow | --ease-out | opacity + translateY(4px) |
| 列表入场 | --dur-base，逐项 +30ms，最多 6 项 | --ease-out | opacity + translateY(6px) |

硬规则：只动 transform 与 opacity（侧边栏展开宽度是唯一例外）。
prefers-reduced-motion: reduce 或设置里关掉动效时，全部时长归零，只保留状态切换。

## 7. 新手引导的视觉

遮罩用 --background 的 72% 不透明度 + 4px 模糊；高亮框是 --accent 描边 + 8px 外发光；
卡片 320px 宽、--radius 圆角、--shadow-card 阴影，进度用「1 / 6」文字而不是圆点。
夜间风格下遮罩更暗（85%），避免深靛蓝底被冲淡。

## 8. 待确认

1. 三套风格的具体观感是否合意 —— 若只要 token 表不变，改动集中在三个 CSS 文件；
2. 默认风格：按计划取 paper（暖底、不刺眼）。新装用户也是 paper，若希望新用户默认 night，
   只需改 DEFAULT_SETTINGS.uiStyle 一处；
3. 动效强度：默认全开，设置里可关；不提供更慢档。
