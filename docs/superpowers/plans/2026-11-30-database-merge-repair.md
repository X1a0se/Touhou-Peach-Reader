# 数据库合并修复与批量冲突裁决实施计划

> **给实现 agent**　使用 subagent-driven-development 或 executing-plans 逐项执行。为每个缺陷先写能复现的测试，再修改实现并验证重开 SQLite 后的结果。

**目标**　正确合并对方库的标签、绑定及其他已纳入合并规则的数据，并在合并页提供「全部采用对方数据库」。

**架构**　桌面端与 Web 共用核心合并服务。预览识别差异并标记正文和图片来源，确认时将裁决后的元数据和资源写入同一 SQLite 事务。批量按钮复用单项选择状态。

**技术栈**　TypeScript、React、Tauri / Web、SQLite、Vitest、pnpm 12.14.0、Node ≥22.12。

**依据**　本次需求、下列行为约定与基线提交 `143458e`。

## 调查结果

现有核心合并测试 8 项通过。另用内存平台生成真实 .tpr，仅对当前工作区的临时探针运行三项测试，完成后已清理探针。

下表为修复后的状态：每条缺陷都已有对应的回归用例。

| 数据 | 现状和证据 | 任务 |
| --- | --- | --- |
| 标签定义 | **已复现 → 已修复**。同 ID 同时间戳的标签会进冲突列表，裁决后按集合整条替换（含名称、别名、类别、`updatedAt`）并单事务落盘，用新实例重开 SQLite 得到「incoming tag」；对方独有的标签按新增写入，不再被本地同名项吞掉。测试 `merge-service-take-incoming-entity-conflicts`、`merge-service-tags-and-bindings`。 [核心裁决](<../../../packages/core/src/merge/merge.ts#L720>) · [提交事务](<../../../packages/core/src/merge/service.ts#L320>) | 1、2 |
| 作者与系列 | **源码确认 → 已修复**。作者、标签、文章、系列共用同一套「较新胜出 / 同时间戳冲突」规则；裁决后整条替换，系列的 `articleIds` 顺序、标签、作者、译者、插图、封面、来源与自动填充字段都随最终实体写入。系列冲突保留单个稳定的 `series:<id>` ID，`fields` 列含 `articleIds`；归属不自洽的章节项在合并前剔除，避免产出 `E_SERIES_ORDER`。测试 `merge-series-order`。 | 1、2 |
| 文章和系列标签绑定 | **已修复**。绑定数组随最终选中实体完整替换，空数组表示清空。编辑器的 `deleteTag` / `mergeTags` 只在绑定数组真的变化时刷新该文章/系列的时间戳（同一次操作共用一个时间戳），不再留下「同时间戳不同绑定」的假冲突。测试 `merge-editor-tag-updated-at`、`edit.test.ts > merge-tags-batch`。 [标签编辑器](<../../../packages/core/src/editor/index.ts#L515>) | 1、2 |
| 文章正文 | **已复现 → 已修复**。`MergeSide` 新增 `hashArticleContent`，正文差异进入同时间戳比较（`fields` 含 `content`，冲突 ID 仍是 `articles:<id>`）；正文来源优先取 `normalizeDatabase` 收集的内联 Markdown，再读外置文件，读不到按「缺来源」处理并在提交前给出标题与 ID，不再写空串。测试 `merge-body-only-conflict`、`merge-body-cache`。 | 3 |
| 图片 | **源码确认 → 已修复**。字节不同仍是必须显式裁决的 `binary-different` 冲突；字节相同（或一侧没有字节）时按实体时间戳规则处理说明、种类、路径等元数据，同字节同时间戳但元数据不同进冲突。裁决后图片的 `file/kind/caption/updatedAt` 与 BLOB、`byte_size`、MIME 在同一事务写入，新图不会留下 `data` 为 NULL 的行。测试 `merge-images`、`merge-image-metadata`、`merge-null-blob`。 | 1、4 |
| 精选与鸣谢 | **源码确认 → 已修复**。精选按 `targetType + targetId` 合并推荐语（去重并集）并保存较新的 `updatedAt`；鸣谢沿用精确 `name/role/link` 键，一侧说明为空时补齐，双边非空且不同则产生 `credits` 冲突（ID 为序列化三元组，同键保留原位置）。预览统计、单项裁决与合并页表格都覆盖这两类。测试 `merge-featured-and-credits`。 | 4 |
| 统计、校验与提交 | **已修复**。回执改用 `outcome.appliedConflicts`；统计与悬空提示（译者、剧情标签、系列标签、插图、精选目标）由同一份裁决派生并重算；预览记录 `databaseId / workspaceDir / library.revision` 并在 `library.withTransaction` 内核对，过期即拒绝且保留可调整的选择；实体差异、正文 UPSERT 与图片 BLOB 同属一个 SQLite 事务，失败整笔回滚（`merge-service-rolls-back`），成功后使正文与字数缓存失效（`merge-body-cache`）；临时目录清理失败只作为 `cleanupWarning` 提示。合并预览复用 `migrateDatabase` 的 schema 检查并收集读包告警（`merge-newer-schema`）。合并页冲突面板新增「全部采用对方」。 | 1、5、6 |

## 行为约定

- 对方库是用户选入的 .tpr，合并结果写入当前库。按现有实体 ID 匹配。两侧同名不同 ID 的实体保留各自引用和疑似重复提示。当前库的身份、名称、版本、来源和说明沿用当前值，更新时间和计数由提交更新。 [实体定义](<../../../packages/schema/src/entities.ts#L8>)
- 沿用较新版本自动胜出及同时间戳冲突默认保留本地的规则。文章、系列的绑定数组随最终选中实体完整替换，空数组表示清空绑定。单侧记录按现有规则并入，整条记录缺失不构成删除信号。
- 同 ID 的两条记录恰好一侧没有 `updatedAt`、内容又不同时，不再把它当成「较旧」静默保留本地，而是进入冲突交给用户裁决，默认仍保留本地。
- 图片字节不同须显式裁决。字节相同时，建议沿用实体时间戳规则处理其元数据。精选推荐语继续取并集。建议鸣谢同键的不同非空说明交给用户裁决。
- 批量按钮覆盖当前预览的所有冲突。用户可再改单项，点击「应用合并」才提交。

## 实施任务

### 1. 让预览列出的冲突真正生效

- [x] 在现有核心用例增加 `merge-service-take-incoming-entity-conflicts`。以同 ID、同一 ISO 时间戳构造作者别名和备注、标签改名与清空别名、系列标题与相同篇目的重排序、文章元数据及不同字节图片的冲突。用混合裁决断言每个集合的最终值、未采用项、实际裁决数、更新和保留计数。以基线运行测试，记录应失败的断言。 [测试夹具](<../../../packages/core/test/merge.test.ts#L46>)
- [x] 在 `applyConflicts(result, decisions, incoming)` 按集合完整替换选中实体，包括图片的 `file/kind/caption/updatedAt`。缺少实际来源时返回可定位错误。由同一份裁决结果派生正文和图片来源、集合 maps、统计及实际应用的冲突 ID，应用层复用这些信息。重算裁决后的引用提示，覆盖译者、剧情标签、系列标签、插图和精选目标。系列排序保留单个稳定的系列冲突 ID，字段列含 `articleIds`。 [核心裁决](<../../../packages/core/src/merge/merge.ts#L291>) · [语义验证](<../../../packages/schema/src/validate.ts#L175>)
- [x] 运行 `corepack pnpm --filter @tpr/core test test/merge.test.ts`。验证所有已有用例和新增用例通过。

### 2. 从标签词表验证到文章和系列的绑定

- [x] 在 [核心合并测试](<../../../packages/core/test/merge.test.ts#L142>) 增加服务级回归。覆盖对方独有且未绑定的角色、剧情、系列和通用标签，对方新文章与系列的角色及剧情绑定，同 ID 较新与较旧分支，双边无时间戳的标签别名冲突，采用对方时清空绑定，以及同名不同 ID 的引用保留。核对预览、`library.snapshot()`、新实例 `restore()` 和重新导入导出的完整 .tpr 四个环节。
- [x] 在编辑器 `deleteTag`、`mergeTags` 中，仅当标签绑定数组确实变化时，为该文章或系列设置同一次操作的 `updatedAt`。给这两个编辑操作加回归，证明变更后的包可以被基于时间戳的合并识别。旧包同时间戳的绑定变化由任务 1 裁决。 [编辑器](<../../../packages/core/src/editor/index.ts#L515>) · [绑定重写](<../../../packages/core/src/editor/index.ts#L219>)
- [x] 重复应用同一合法 .tpr，检查没有重复定义或绑定。用 `tags/tag_aliases/article_tags/series_tags` 查询定位持久化差异。按包内 JSON、`preview.snapshot`、候选结果、SQLite 重开和界面 refresh 的顺序定位首次偏差。运行 `corepack pnpm --filter @tpr/core test`。 [全量导出](<../../../packages/core/src/db/export.ts#L60>) · [界面刷新](<../../../apps/desktop/src/library/useLibrary.ts#L233>)

### 3. 比较文章正文并恢复旧包内联正文

- [x] 新增 `merge-body-only-conflict`，两侧元数据完全相同，正文为 `base body` 与 `incoming body`。断言相同时间戳生成唯一 `articles:<id>` 冲突，字段包含 `content`。用独立夹具分别验证默认保留和采用对方。另覆盖较新或较旧正文、同正文、合法空正文、外置文件缺失和旧包内联字符串。内联夹具直接写文章 JSON，避免测试 helper 提前转成文件。
- [x] 在 `MergeSide` 增加 `hashArticleContent(id: string): Promise<string | null>`，或用等价的来源接口，把正文差异加入同时间戳的元数据比较。优先消费归一化返回的内联 Markdown，再读外置文件。用 `null` 或 Map 缺项表示读不到正文，保留实际空字符串。需要采用的正文缺失时在提交前提示标题或 ID，并保留原库与预览。 [比较接口](<../../../packages/core/src/merge/merge.ts#L41>) · [来源](<../../../packages/core/src/merge/service.ts#L103>)
- [x] 测试预热正文和字数缓存后仍能读到合并后的正文。与任务 5 的事务缓存处理联测。运行 `corepack pnpm --filter @tpr/core test test/merge.test.ts`。

### 4. 补齐图片、精选、鸣谢及读包提示

- [x] 图片夹具覆盖同字节不同时间戳的说明、种类或路径更新，同字节同时间戳元数据冲突，不同字节的两种裁决，以及较旧同字节图片。断言重开后的元数据、BLOB、MIME 和大小，并保留现有 NULL BLOB、包中缺图的兼容回归。字节不同继续作为显式冲突。 [图片比较](<../../../packages/core/src/merge/merge.ts#L176>) · [BLOB 写入](<../../../packages/core/src/db/sql/store.ts#L1178>)
- [x] 精选按 `targetType + targetId` 合并推荐语并保存较新的 `updatedAt`。鸣谢沿用精确 `name/role/link` 键，一侧说明为空时补齐，双边非空且不同则增加 `credits` 冲突。用序列化三元组构造稳定 ID，同键保留原位置。同步调整集合类型、预览统计、中文显示和单项裁决。新增覆盖去重、两种裁决、不同键独立和重开持久化的测试。 [精选与鸣谢](<../../../packages/core/src/merge/merge.ts#L204>)
- [x] 合并预览复用直接导入的 schema 版本检查，收集读包时跳过实体的警告，便于定位对方包内已缺失的记录。覆盖较新 schema 报错和无效标签条目提示。沿用缺图兼容行为。运行 `corepack pnpm --filter @tpr/core test`。 [直接导入](<../../../packages/core/src/db/import.ts#L65>) · [读包告警](<../../../packages/core/src/db/read.ts#L65>)

### 5. 原子提交与过期预览

- [x] 新增 `merge-service-rolls-back`。注入事务中途失败，断言原正文、图片 BLOB、标签及绑定完整，新增记录不存在，revision 保持原值，预览可重试。新增 `merge-rejects-stale-preview`，覆盖预览后切库和当前库被编辑。增加文章与系列混合裁决导致 `E_SERIES_ORDER` 的用例。
- [x] 在预览记录目标库 ID、workspace 路径和 `library.revision`，在 `library.withTransaction` 的串行写入上下文中核对。候选验证通过后，通过 `TransactionWrite` 一次写入实体差异、正文 UPSERT、图片 BLOB 和大小。事务成功后使正文和字数缓存失效，保留现有 revision 刷新机制。失败时保留可调整的选择。成功提交后的临时目录清理失败需单独呈现，避免提示用户重新执行已提交的合并。 [事务接口](<../../../packages/core/src/db/library.ts#L43>) · [正文缓存](<../../../packages/core/src/db/content-store.ts#L41>) · [现有 BLOB 事务范例](<../../../packages/core/src/editor/smart-import-commit.ts#L239>)
- [x] 运行 `corepack pnpm --filter @tpr/core test`。以新实例重开结果库并通过完整导出与重新导入验证七类集合和正文、图片内容。

### 6. 增加「全部采用对方数据库」

- [x] 在冲突面板标题旁增加按钮。有冲突时显示，忙碌期间禁用。遍历当前 `report.conflicts`，以全部 `conflictId` 生成 `Record<string, Decision>`，值均为 `take-incoming`，一次调用 `setDecisions`。按钮更新现有 radio 状态，用户可以改单项。 [冲突面板](<../../../apps/desktop/src/pages/MergePage.tsx#L224>)
- [x] 继续用「应用合并」提交当前决策。回执使用 `outcome.appliedConflicts` 与最终统计，成功后刷新库。取消和换包清空旧选择。换包准备失败时已丢弃的预览不可提交。 [确认与切换](<../../../apps/desktop/src/pages/MergePage.tsx#L32>)
- [x] 用项目桌面应用或 Web 预览操作包含多类冲突的测试包。点击批量按钮时各行选中「用对方」，此时 SQLite 内容维持原值。改回其中一项再提交，重开后该项保留本地，其他项采用对方，回执与实际结果一致。另验证零冲突、忙碌、取消、换包和错误后改单项重试。

## 交付验收

- [x] 更新调查表，逐类记录自动更新、冲突选择、保留规则及测试结果。明确已复现的缺陷和按产品语义保留的数据。
- [x] 用真实 .tpr 验证同时间戳标签、正文、图片说明更新、系列归属冲突和事务回滚。提交前后核对本库、原始对方包及重开后的结果。
- [x] 运行 `corepack pnpm --filter @tpr/core test test/merge.test.ts`、`corepack pnpm check` 和 `corepack pnpm build:web`。交接时附退出结果、合并页实测记录及旧包兼容结果。

## 验证记录（0.2.1）

- `corepack pnpm --filter @tpr/core exec vitest run test/merge.test.ts` → 21 tests passed（10 项基线用例 + 11 项任务 1–5 的回归用例）。
- `corepack pnpm check` → 全部通过（core 274 项、desktop 293 项测试通过，依赖边界检查通过）。
- `corepack pnpm build:web` → `✓ built in 6.42s`，无错误（仅剩既有的 chunk 体积提示）。
- 本轮顺带修掉的两处隐患：①`library.runTransaction` 把附加语句排到差异语句之后，主表 `DELETE` 会先删掉随后 UPSERT 的行，同一事务里必然撞唯一键回滚——现在按「删主表」语句的位置重排，附加语句一律在前；②编辑器的 `deleteTag` / `mergeTags` 改写绑定时不刷新实体时间戳，合并时会被判成同时间戳差异。
- 旧包兼容：`merge-null-blob`（本地 NULL BLOB + 对方缺图）、`merge-newer-schema`（对方 schemaVersion 过新）、`merge-body-cache`（旧包无外置正文时仍按内联 Markdown 合并）均保持在回归集里。

## 第二轮修复（0.2.1 内部补丁）：缺修改时间的实体差异不得静默保留

### 问题

把对方库合并进本地库时，对方角色标签「维缦·浅间」没有替换本地「帷幔·浅间」，合并页也没有列出这条冲突，用户无从裁决。

### 真实包实测

两侧 `.tpr` 的 manifest 同为 `schemaVersion: 1`、`databaseId: db_fixture0001`。

| 数据 | 实测结果 |
| --- | --- |
| 包体 | 对方 47009521 字节（11-27 20:50），本地 47881875 字节（11-29 23:13） |
| 实体数 | 作者 75 / 78，标签 244 / 258，文章 1161 / 1165，系列 47 / 49 |
| 目标标签 `t_4cc8ca48e4b8` | 对方 `{category: 'character', name: '维缦·浅间', aliases: ['浅间维缦']}`，**无 `updatedAt`**；本地 `{name: '帷幔·浅间', updatedAt: '2026-11-14T15:44:15.748Z'}`，无别名 |
| 标签时间戳 | 对方 244 个标签**全部**没有 `updatedAt`；本地 258 个里有 126 个没有 |
| 同 ID 标签差异 | 重叠 244；去掉 `updatedAt` 后相同 234；不同 10 条，且 10 条全是「对方缺 `updatedAt`、本地有」，差异均为改名或别名 |
| 其余集合 | 作者重叠 75 全同；系列重叠 47 全同；精选 3 条、鸣谢 4 条全同 |
| 图片 | 共有 127 张，zip 内 CRC32 与元数据 JSON 全部一致，没有字节冲突 |
| 文章 | 重叠 1161，逐字段值全同，但**键序不同**（对方 `content` 排在 `authorIds` 前）；正文 `.md` 只有 `articles/a_fidhihrj081m9bzr.md` 一篇不同，且对方时间戳更旧，按「较新者胜出」保留本地属于既有规则 |

### 根因

- `stampOf()` 把缺失的 `updatedAt` 返回成空串，对方记录因此被当成「比本地更旧」。
- `mergeEntityCollection()` 在 `incomingAt < baseAt` 时直接 `kept`，不产生任何冲突；`mergeImages()` 同理。这条差异于是在界面上完全不可见。
- 旧比较函数用 `JSON.stringify` 比较对象，对键序敏感，同一份内容换个键序就会被误判成「不同」。

### 实施任务

- [x] 7. 比较器规范化。[核心合并](<../../../packages/core/src/merge/merge.ts>) 里的 `stripNoise` 换成递归的 `canonicalize`（按 key 排序、丢弃 `updatedAt`），`deepEqualIgnoringUpdatedAt` 与 `changedFields` 都改用它，消除键序造成的假差异。
- [x] 8. 缺时间戳差异进冲突。`Conflict.kind` 新增 `missing-timestamp-different-content`，并携带 `baseUpdatedAt` / `incomingUpdatedAt` 供界面展示。同 ID 且恰好一侧没有 `updatedAt`、内容不同时生成冲突，默认保留本地；`mergeEntityCollection` 与 `mergeImages` 同步该规则。恰好一侧缺时间戳但内容相同时仍按保留处理，不打扰用户。
- [x] 9. 合并页可读化。[冲突面板](<../../../apps/desktop/src/pages/MergePage.tsx>) 显示中文集合名、裁决原因，以及「本库：… ｜ 对方：无记录」的时间对照。
- [x] 10. 回归。`packages/core/test/merge.test.ts` 增加 6 项：缺时间戳标签冲突、服务级真实包往返、缺时间戳作者、缺时间戳图片元数据、内容相同不进冲突、纯键序差异不进冲突。

### 与初版的差异

两侧**都**缺 `updatedAt` 时仍判 `same-time-different-content`，新类型只用于「恰好一侧有时间戳」。原因是既有用例 `merge-tag-alias-conflict` 与 `merge-image-metadata` 的夹具本身不带时间戳，并断言同时间戳冲突；且双边都缺时不存在单方向丢数据的问题。

采纳对方时保留对方记录的原始时间戳（可能为空），不做补写。

### 交付验收

- [x] 27 项合并用例全部通过，其中 6 项为本轮新增回归。
- [x] 用真实 1127 / 1129 两个包核对了标签、作者、系列、文章、图片的差异来源，确认无字节冲突。
- [x] 便携版 0.2.1 已重建并覆盖到 `D:\Touhou Peach Reader Portable\东方桃图吧大书库.exe`（2026-11-30 16:25）。应用内用真实包复测 `1127 → 1129` 的「维缦·浅间」裁决，留给用户点一次合并确认。

## 验证记录（0.2.1 第二轮）

- `corepack pnpm --filter @tpr/core exec vitest run test/merge.test.ts` → 27 tests passed（10 项基线 + 11 项任务 1–5 回归 + 6 项本轮回归）。
- `corepack pnpm check` → exit 0，desktop 41 个文件 / 293 项测试通过，依赖边界检查与 Tauri API 检查均通过。
- `corepack pnpm build:web` → `✓ built in 5.02s`，无错误（仅剩既有的 chunk 体积提示）。
- `corepack pnpm release:quick --version 0.2.1 --check` → exit 0，`✔ 已更新本机免安装版：D:\Touhou Peach Reader Portable\东方桃图吧大书库.exe`；版本 0.2.1，构建时间 2026-11-30 16:25，6666240 字节，sha256 `6332be21bbf064f63cefa939e5580626c92e4eddc91b260380dde0d6df039385`。未生成 NSIS、未改动安装版与 `dist/portable`。

