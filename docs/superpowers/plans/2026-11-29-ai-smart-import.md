# AI 智能导入 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** 在《东方桃图吧大书库》编辑器增加「AI智能导入」，从本地文件或网址生成可预览的短篇或系列，并可选用用户自己的 API 推荐书库已有标签。

**Architecture:** 来源适配器把输入转换为有序正文和图片。纯函数生成导入预览，经用户确认后调用书库编辑层一次提交。网络、密钥和文件暂存留在桌面平台层。

**Tech Stack:** React 19、TypeScript、Tauri 2、Rust、SQLite、Vitest、DeepSeek API。

**Spec:** 本文下方的「交付规格」是独立执行所需的规格。贴吧导入行为参考 [tieba-peach-import-0.2.0.zip](<../../../dist/tieba-peach-import-0.2.0.zip>) 中的 SKILL.md、build.mjs、crawl.mjs。归档条目已核实，实际抓取兼容性由任务 7 验证。

## 交付规格

| 入口 | 纯文本 | 图片识别文本 | 纯图片 |
|---|---|---|---|
| TXT / Markdown | 本地解码并保留 Markdown | 无图片时不可选 | 无图片时不可选 |
| DOCX | 沿用现有段落转换 | 抽取正文中的嵌入图片，按文档顺序识别 | 保留嵌入图片顺序及原有说明文字 |
| PDF | 本地抽取文字层，缺少文字层的页面有提示 | 逐页渲染，扫描页按 OCR 结果生成正文 | 逐页渲染为插图 |
| PNG / JPEG / WebP 多选 | 无文本层时不可选 | 按预览顺序识别 | 按预览顺序保存为插图 |
| 贴吧公开帖子 | 楼主楼层正文 | 识别楼主图，位置可选图前、图后、仅识别文本 | 保留楼主图和说明文字 |
| 普通公开网页 | 提取正文和标题 | 识别正文区域的图片 | 保留正文区域图片和说明文字 |

- 新建短篇时生成一篇。新建系列时按明确章节标题优先分组，其他内容以约 3000 字为目标，贴吧按完整楼层分界，图片合集按页或图数分组，预览可调整顺序和分界。整帖获取完毕只代表抓取完成，系列默认连载中，状态由用户明确指定。
- 预览显示标题、正文、章节顺序、图片、封面、作者、原出处、标签和书库。贴吧默认使用首楼首图，缺图时才用全帖首图。系列共享封面。原作者可匹配已有作者或由用户确认新建。简介初始为空。短篇和系列都允许用户确认分级。
- AI 标签默认关闭。仅候选中的人物、情节标签可被选中，系列首版逐章推荐。纯图模式只有在用户启用标签并同意图片发送时才请求图像理解。没有文字且视觉不可用时继续手动选标签。推荐和保存之间重新校验标签类别与 ID。
- 确认前只有本地预览和临时文件。一次确认只提交一个来源到选定书库。取消可退出解析与网络阶段，数据库提交开始后等待回执。成功回执给出条目链接和数量。失败保留可编辑预览，并允许重试同一批次。
- **里程碑 A** 发布本地文件、系列、OCR、标签与纯图。**里程碑 B** 接入公开网页和贴吧。A 可独立发布，B 的贴吧适配取决于实际页面验证。

## Global Constraints

- 以 0.2.0 桌面代码为基线。执行前核对当前分支、工作树和根脚本。实现分支由执行 agent 管理。
- 首版针对 Windows，API 提供商固定 DeepSeek 官方 HTTPS，Key 由用户输入，默认仅保留在桌面进程内存。后续持久化可单独实现 Windows 凭据存储。
- 文本和原图本地处理不开启网络。每个需要上传内容的操作先显示供应商、数据类型和估算量。来源网页请求和 API 请求走独立客户端。
- 保持 core 的平台无关性，Tauri invoke 留在桌面适配层。导入调用书库内部写入队列。提供商输出只作为数据处理。预览使用本项目 Markdown 渲染配置。
- 首版上限是输入单文件 20 MiB、PDF 100 页、多选图片 100 张、整批暂存 100 MiB。命中上限时给出拆分提示。文本长度按 Unicode 字符计算。用户文件和生产书库留给用户自己使用，验收使用授权样本和临时书库。

## Review Focus

- 乱码和 PDF 空文字层会造成无声缺页。任务 2 校验字符和逐页告警。
- AI 返回已删除、跨类别或虚构标签。任务 3 双重校验。
- 报错发生在部分正文或图片已经写入之后。任务 4 验证事务回滚及重复提交。
- 用户切换书库或取消后收到上一次请求。任务 4 和任务 5 校验目标书库和任务代号。
- 网页重定向和页面图片请求可能脱离抓取范围。任务 6 和任务 7 验证访问边界和失败回退。

## 文件分工与验证命令

| 位置 | 职责 |
|---|---|
| [core 编辑器入口](<../../../packages/core/src/editor/index.ts>) 与新建的 packages/core/src/editor/smart-import.ts | 导入类型、预览、批量保存入口 |
| [正文解析器](<../../../packages/core/src/editor/document-import.ts>) 与新建的 apps/desktop/src/editor/import-file.ts | 本地文档检测、DOCX 图片、PDF 渲染和图像来源 |
| 新建 apps/desktop/src/editor/import-api.ts 和 apps/desktop/src-tauri/src/commands/ai_import.rs | DeepSeek 调用、限额、取消和错误映射 |
| [书库写入队列](<../../../packages/core/src/db/library.ts>) 和 [SQLite 差异写入](<../../../packages/core/src/db/sql/store.ts>) | 元数据、正文和 BLOB 的事务提交 |
| [编辑器页面](<../../../apps/desktop/src/pages/EditorPage.tsx>) 与新建的 apps/desktop/src/editor/SmartImportPanel.tsx | 标签页、预览、任务状态和回执 |
| 新建 apps/desktop/src/editor/import-url.ts 和 apps/desktop/src-tauri/src/commands/import_url.rs | 普通公开网页和独立贴吧适配 |

下文的 core 测试使用 `corepack pnpm --filter @tpr/core test <文件名>`，桌面测试使用 `corepack pnpm --filter @tpr/desktop test <文件名>`。每项先运行新增用例，确认失败原因符合预期，再实现并重跑。每项独立提交。最终运行 `corepack pnpm check`、`corepack pnpm build:web`、`cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml`。

## 里程碑 A：文件导入

### 1. 定义输入和预览

文件为 packages/core/src/editor/smart-import.ts、packages/core/src/index.ts 和 packages/core/test/smart-import.test.ts。

接口约定如下。

~~~ts
export type ImportBlock = {
  id: string;
  markdown: string;
  imageIds: string[];
  heading?: string;
};
export type ImportSource = {
  title: string;
  url?: string;
  authorName?: string;
  coverId?: string;
  blocks: ImportBlock[];
  warnings: string[];
};
export type ImportOptions = {
  mode: 'short' | 'series';
  content: 'text' | 'ocr' | 'images';
  ocrPlacement: 'before' | 'after' | 'only';
};
export type ImportChapter = {
  key: string;
  title: string;
  markdown: string;
  blockIds: string[];
  imageIds: string[];
  characterTagIds: string[];
  plotTagIds: string[];
};
export type ImportPlan = {
  title: string;
  sourceUrl?: string;
  authorName?: string;
  coverId?: string;
  mode: ImportOptions['mode'];
  chapters: ImportChapter[];
  warnings: string[];
};
export function buildImportPlan(
  source: ImportSource,
  options: ImportOptions,
  ocrByImageId?: ReadonlyMap<string, string>,
): ImportPlan;
~~~

- [ ] 增加 `shortKeepsOneChapter`、`seriesSplitsOnBlocks`、`ocrKeepsUnrecognizedImages` 和 `keepsExplicitHeadings`。分别断言单篇、输入块 ID 按原顺序且恰好出现一次、成功识别图从插图列表移除但封面保留、显式标题成为章节边界。断言合计 21 张无文字图按 20 张一组生成两章。
- [ ] 运行 core 的 `smart-import.test.ts`，确认所需导出或行为缺失。
- [ ] 实现 `buildImportPlan`。标题遵守现有 schema 的 300 字限制。OCR 空结果在预览标注并允许保留原图。全空文本且无图片的输入给出错误。分章以完整 block 为单位，单块超标时保留该块。
- [ ] 重跑测试并提交 `feat: build smart import previews`。

### 2. 接入本地文件及素材

修改现有正文解析器，创建 apps/desktop/src/editor/import-file.ts 和 apps/desktop/test/import-file.test.ts。将 PDF.js 的 worker 作为桌面构建本地资源打包，按需载入。

~~~ts
export type ImportAsset = {
  id: string;
  file: File;
};
export type ResolvedImport = {
  source: ImportSource;
  assets: ImportAsset[];
};
export function readImportFiles(
  files: readonly File[],
  content: ImportOptions['content'],
  signal: AbortSignal,
): Promise<ResolvedImport>;
~~~

- [ ] 写 `preservesMarkdownAndChinese`、`docxReadsImagesInRelationshipOrder`、`mixedPdfReportsBlankPages`、`capsPdfAndRejectsEncryptedFile`。覆盖 UTF-8 和 GB18030 文本、Markdown 标题、Word 图片关系、PDF 第 2 页无文字的页号和密码错误。沿用已有 `document-import.test.ts`。
- [ ] 运行 core 文档导入测试与桌面 `import-file.test.ts`，确认新用例失败。用两个小 PDF fixture 验证真实 worker 路径和文字层，普通单测可注入解析假对象。
- [ ] 本地解码 TXT / MD。DOCX 按正文引用提取内部媒体，忽略外链并复用现有解压上限。PDF 保留页序，纯文本提醒缺页，OCR 与纯图按需渲染。支持一个文档或一组图片，原始选择顺序可由预览调整。校验实际可读格式和大小。取消时释放 PDF worker、对象 URL 与未使用的图像缓冲。
- [ ] 重跑两套测试和 Vite 构建并提交 `feat: resolve documents and images for smart import`。

### 3. 接入用户 API、OCR 和候选标签

修改 [Tauri 注册](<../../../apps/desktop/src-tauri/src/lib.rs>) 和命令模块，新增 Rust 命令、桌面客户端与 apps/desktop/test/import-api.test.ts。供应商契约参见 [DeepSeek OCR](https://api-docs.deepseek.com/zh-cn/guides/ocr/) 和 [官方价目](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)。

~~~ts
export type TagCandidate = {
  id: string;
  category: 'character' | 'plot';
  name: string;
  aliases: string[];
};
export type SuggestedTags = Pick<ImportChapter, 'characterTagIds' | 'plotTagIds'>;
export function recognizeImage(asset: ImportAsset, signal: AbortSignal): Promise<string>;
export function suggestTags(
  chapter: ImportChapter,
  candidates: readonly TagCandidate[],
  images: readonly ImportAsset[],
  signal: AbortSignal,
): Promise<SuggestedTags>;
~~~

- [ ] 写 `filtersInventedAndWrongCategoryIds`、`marksTruncatedOcrAsIncomplete`、`reportsAuthQuotaAndTimeout`、`returnsEmptyWhenNoCandidates`。以合成响应覆盖重复 ID、错类别、格式异常、OCR 的 `finish_reason=length`、401、402、429 和超时。
- [ ] 跑桌面 `import-api.test.ts` 与 Rust 测试，确认新行为未实现。
- [ ] Rust 提供窄命令 set、clear、chat、ocr。固定官方 HTTPS 端点，机密只留进程，错误不包含请求正文、Key 或图片。请求设置超时，取消后丢弃迟到结果，界面说明供应商已收到的请求可能计费。OCR 每张图片或每页结果分开记录。标签用 `deepseek-flash` 非思考模式，先用名称和别名检索候选，最多 60 个，每章正文最多 12000 字，超限给出截取提示。无匹配时从当前类别取稳定候选供模型建议。输出按候选 ID 和类别过滤。费用展示按当期价格估算并标注，已有 usage 时显示实际用量。
- [ ] 通过 mock 完成重跑，再用授权样例执行一次 Key 验证、OCR 与标签 smoke，记录返回形状与实际用量。提交 `feat: add DeepSeek OCR and tag suggestions`。

### 4. 一次事务保存短篇、系列和图片

修改 core 编辑器、书库写入队列和 SQLite store，新建 packages/core/test/smart-import-commit.test.ts。现有单篇接口继续供常规表单调用。

~~~ts
export type StagedImportImage = {
  sourceId: string;
  ext: string;
  stagedFile: string;
};
export type ConfirmedImport = {
  databaseId: string;
  importId: string;
  plan: ImportPlan;
  images: readonly StagedImportImage[];
  author: { existingId: string } | { newName: string } | null;
  status: SeriesDraft['status'];
  r18: boolean;
};
export type ImportReceipt = {
  articleIds: string[];
  seriesId?: string;
  imageCount: number;
};
// Editor 增加 commitImport(input: ConfirmedImport): Promise<ImportReceipt>
~~~

- [ ] 写 `rollsBackBodyAndBlobWhenBatchFails`、`sameImportIdReturnsSameReceipt`、`rejectsWrongLibraryBeforeFirstWrite`、`storesSeriesInPreviewOrder`、`rejectsStaleTagAndDifferentPayloadWithSameId`。至少用临时 SQLite 加载器在提交末尾注入失败，读回正文、图片和元数据验证全量回滚。测试校验后到提交前的书库切换。
- [ ] 跑 core `smart-import-commit.test.ts`。新增用例应因缺少批量进口或目标行为失败。
- [ ] 在书库现有写入队列内捕获目标载入实例，并让载入和切换与提交串行。先校验整批、当前标签、素材和引用。复用差异语句生成器与现有 `platform.sql.bulkWrite` 的单事务能力，把正文和暂存的 BLOB 与验证后的元数据一起提交。普通 `batch` 参数仅支持标量。复用已有分级字段和词语计数缓存失效机制。以同一库内事务记录 `importId`、输入指纹和回执，重复确认且指纹相同时返回已有回执。UI 编辑失败预览后生成新 ID 时先判定前次提交结果。图片使用现有压缩入口生成暂存素材，事务后清理。针对临时磁盘读取失败、重复提交和宿主重启后再打开书库的情况读回核验。
- [ ] 重跑 core 测试和 Rust SQL 测试，提交 `feat: commit smart import in one library transaction`。

### 5. 交付编辑器完整流程

修改 EditorPage.tsx，创建 SmartImportPanel.tsx、apps/desktop/src/editor/import-session.ts、apps/desktop/test/import-session.test.ts。UI 依赖任务 1–4。

- [ ] 定义 `ImportSession` 和 `reduceImportSession(state: ImportSession, event: ImportEvent): ImportSession`。写 `ignoresStaleResultAfterCancel`、`keepsPreviewOnApiFailure`、`locksDuplicateConfirm`、`clearsPreviewOnLibraryChange`。断言过期事件不能覆盖当前任务，API 出错保留内容，提交期间只发一次请求，切换库清除旧确认目标。
- [ ] 跑桌面 `import-session.test.ts` 验证失败。
- [ ] 在编辑器加「AI智能导入」标签。状态为待选来源、解析中、预览、提交中和完成。按矩阵禁用不可用组合并解释原因。预览允许编辑正文、标题、顺序、章节边界、标签和分级。进入提交前显示目标库及篇数。OCR 失败按图片或页面重试，用户可保留图片。API 失败后允许局部重试与继续手工操作。用原有刷新和回执入口打开保存后的文章。
- [ ] 在 Windows 安装版和便携版各用临时库跑一遍文件流程。核验无 Key 纯文本、OCR 后手工修正、纯图顺序、系列章节、标签按章应用、终止后无旧任务回写。
- [ ] 跑全量验证命令。提交 `feat: add smart import editor panel` 并形成里程碑 A。

## 里程碑 B：网址导入

### 6. 接入一般公开网页

创建 import-url.ts、import_url.rs 和 apps/desktop/test/import-url.test.ts，修改面板入口。复用任务 1 的块模型与任务 2 的素材模型。

~~~ts
export function readImportUrl(
  url: string,
  content: ImportOptions['content'],
  signal: AbortSignal,
): Promise<ResolvedImport>;
~~~

- [ ] 写 `extractsArticleAndKeepsImageOrder`、`deniesNonPublicDestinationsAndRedirects`、`rejectsOversizeAndOffersFileFallback`。使用本地 HTML fixture 与注入网络假对象。验证正文、作者、来源、图片顺序以及受限响应的 UI 提示。
- [ ] 跑桌面 `import-url.test.ts` 和 Rust 导入测试，观察失败。
- [ ] 在原生客户端获取公开 HTTP(S)，逐跳校验协议、解析后的目标地址和重定向，拒绝本机、私网、链路本地和保留目标，图片子请求执行同样校验。请求与供应商 Key 和浏览器登录数据隔离。限定最多 3 次跳转、正文 HTML 5 MiB、合计 100 MiB。正文提取使用成熟的可读性库，对图片 URL 先解析再校验。仅提取可渲染文本和许可的图片类型。无可提取正文、需要登录或访问失败时提供保存文件再导入的提示。
- [ ] 重跑用例，使用公开授权页面验收，提交 `feat: import public web articles`。

### 7. 验证并接入贴吧专用来源

在 import-url.ts 中按贴吧帖子域名和路径分派，创建 apps/desktop/src/editor/import-tieba.ts、apps/desktop/test/import-tieba.test.ts。接口为 `readTiebaImport(url: string, content: ImportOptions['content'], signal: AbortSignal): Promise<ResolvedImport>`。

- [ ] 解包参考文件到工作区暂存目录，阅读 SKILL.md、crawl.mjs、build.mjs 的数据形状和限制。选择用户有权导入的公开样本，验证一个图文多页帖和一个纯文本帖。以能稳定取得楼主 ID、楼层顺序、分页和正文为发布条件。无法取得时保留本地文件入口；明确记录测试页类型、失败原因和是否仍有可用的数据来源。
- [ ] 写 `onlyKeepsOriginalPosterAndDropsReplies`、`deduplicatesFloorsAndSharesCover`、`reportsIncompletePagination`、`roundTripsTextWithoutReplacementCharacters`。使用去身份化 fixture 覆盖一楼作者匹配、重复楼层、缺页、楼中楼与图片顺序。
- [ ] 跑桌面 `import-tieba.test.ts` 验证失败。实现可验证的公开来源适配，沿用项目网络边界。完整楼层转成一个 block，保留出处、首图、已有标题和正文顺序。部分抓取时列出缺页并由用户明确决定是否只导入当前内容。遇到登录要求或站点拒绝访问时退出该来源并提示文件回退。
- [ ] 重跑测试并使用合规真实样本验证桌面运行。只有验证通过才启用贴吧直链入口。提交 `feat: import public Tieba threads` 或记录回退行为和未启用的原因。

## 最终交付核对

- [ ] 将测试输入、导入模式、预期章数和读回结果列入交付记录。每个保留的格式至少有一个真实 fixture 和一个失败样本。
- [ ] 复查现有文章、系列、图片管理和普通文档导入的回归测试。核对标签建议不会创建新标签，删除中的标签不会被写回。
- [ ] 导出临时书库，再重新导入，核查正文、图片、章节顺序、作者、标签、出处和封面。模拟取消、余额不足和事务失败再试。
- [ ] 运行全部验证命令，审阅最终 diff，记录实际命令结果和仍受限的网址类型。交付给用户时注明完成到 A 或 B，以及可直接打开的验证路径。
