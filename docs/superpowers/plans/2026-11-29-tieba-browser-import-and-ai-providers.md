# 贴吧浏览器导入与多供应商 API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** 交付保留楼层与图片的贴吧采集结果导入，验证浏览器协助直链，并让用户按用途配置 DeepSeek、其他兼容供应商或自定义模型服务。

**Architecture:** 贴吧来源统一转换为现有 ResolvedImport，交给编辑器预览与入库。AI 请求经 Tauri 原生层按配置选择协议与目标地址，现有 OCR 和标签消费逻辑继续使用归一化结果。

**Tech Stack:** React、TypeScript、Vitest、Tauri、Rust、Windows WebView2、OpenAI 兼容 Chat Completions、DeepSeek OCR。

**Spec:** 本文是对[原实施计划](<2026-11-29-ai-smart-import.md>)的增量。贴吧补交原计划任务 7，模型配置扩展原计划任务 3 和 5。两条工作线可独立交付。任务 3 和 6 同改面板，由集成者依序接线。

## 现状与选型

- 本机直接 HTTP 请求返回 403，PC 页使用虚拟列表。当前贴吧适配器已经定义 TiebaThread 和 TiebaFetcher，缺少默认联网后端。它按抓取数量推断缺页，并在 OCR 模式提前退出。面板对贴吧链接显示未启用。 [适配器](<../../../apps/desktop/src/editor/import-tieba.ts#L50>) · [读取入口](<../../../apps/desktop/src/editor/import-tieba.ts#L283>) · [面板提示](<../../../apps/desktop/src/editor/SmartImportPanel.tsx#L577>)
- 用户目前配置单个 DeepSeek Key。Rust 固定端点和模型白名单，前端复用 AiTransport 发起标签、视觉和 OCR 请求。 [Rust 命令](<../../../apps/desktop/src-tauri/src/commands/ai_import.rs#L20>) · [前端 transport](<../../../apps/desktop/src/editor/import-api.ts#L49>)
- **采用 OpenAI 兼容协议作为首版通用接入。** 原生层复用当前 HTTP 实现，以 base URL、模型 ID 和 Bearer Key 发起非流式 Chat Completions。提供 DeepSeek、OpenRouter、Ollama 与自定义兼容预设。OpenRouter 的上游模型和 Ollama 的本地模型各自有能力差异，预设只提供协议与连接默认值。 [OpenRouter API](https://openrouter.ai/docs/api/reference/overview) · [Ollama 兼容接口](https://docs.ollama.com/api/openai-compatibility.md)
- Vercel AI SDK 有成熟的 OpenAI-compatible 适配包，适合已有 JS 服务端的部署。项目已有原生网络和密钥边界，首版在 Rust 扩展现有 transport。LiteLLM 可作为用户自行部署的兼容网关，用于接入其他上游协议。 [Vercel AI SDK](https://ai-sdk.dev/providers/openai-compatible-providers) · [LiteLLM Proxy](https://docs.litellm.ai/docs/proxy/quick_start)
- 专用按页 OCR 保留 DeepSeek 官方接口。支持视觉输入的兼容聊天模型可用图片转文字路由，预览标明“视觉模型识别”，费用按供应商聊天计价。自定义端点支持 OpenAI 兼容协议。其他原生私有协议可借助兼容网关接入。 [DeepSeek OCR](https://api-docs.deepseek.com/zh-cn/guides/ocr/)

## Global Constraints

- 贴吧直链依赖 Windows WebView2 可见窗口的实测结果。窗口与编辑器隔离，用户操作正常页面加载与翻页，只读取当前帖已返回的内容。登录要求、验证码或访问拒绝进入采集文件回退。归档可用于比对格式与域模型。 [参考技能归档](<../../../dist/tieba-peach-import-0.2.0.zip>)
- 导入预览与已选书库沿用现有写入边界。OCR、标签和纯图各按现有预览流程提交。任何网络或识别失败都保留当前预览。
- 供应商配置元数据保存在应用设置，Key 按配置 ID 放在原生进程内存，重启后重新输入。读取状态只返回 hasKey。供应商请求开始前显示目的地址与待发送的数据类型。切换供应商或修改主机及端口后重新确认。
- 非本机 URL 默认 HTTPS。明确选择本机服务时可用字面量 localhost、127.0.0.1 或 [::1] 的 HTTP。拒绝 URL 用户信息、查询和片段。供应商 URL 只从本机用户设置读取。禁用自动重定向。将认证、限流、余额、模型不可用、协议不兼容分别呈现。
- 仅用授权样例和测试库验收。新增用例按红、绿、独立提交的顺序执行。网页兼容与第三方模型的实际联通结果列入交付记录。

## Review Focus

- 只取得第 1、3 页时明确缺第 2 页。任务 1、2。
- 楼主身份不明或同名时进入核对流程。任务 1。
- 浏览器关闭或取消后收到旧事件，预览保持当前任务。任务 2、3。
- 供应商改地址、切换配置或响应重定向时，Key 与正文不会发往旧确认之外的目标。任务 4、5。
- 文本探测通过但模型不接受图片时，标签文本路由仍可用，OCR 保留原图与重试入口。任务 5、6。

## 文件分工与验证

| 位置 | 职责 |
|---|---|
| [import-tieba.ts](<../../../apps/desktop/src/editor/import-tieba.ts>)，新建 apps/desktop/src/editor/import-tieba-bundle.ts | 采集文件读取、来源转换、缺页与素材匹配 |
| 新建 apps/desktop/src-tauri/src/commands/tieba_browser.rs 与 apps/desktop/src/editor/tieba-browser.ts | WebView2 会话、取消与页码事件 |
| [ai_import.rs](<../../../apps/desktop/src-tauri/src/commands/ai_import.rs>)，新建 apps/desktop/src-tauri/src/commands/ai_provider.rs | 供应商路由、端点和原生进程密钥 |
| [import-api.ts](<../../../apps/desktop/src/editor/import-api.ts>)，新建 apps/desktop/src/editor/ai-provider.ts、apps/desktop/src/editor/AiProviderSettings.tsx | 配置与能力、OCR 结果归一、连接探测 |
| [SmartImportPanel.tsx](<../../../apps/desktop/src/editor/SmartImportPanel.tsx>) | 两条工作线的入口、确认与错误回退 |

桌面单测使用 `corepack pnpm --filter @tpr/desktop test <测试文件名>`。Rust 用 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml`。集成后执行 `corepack pnpm check` 与 `corepack pnpm build:web`。WebView2 使用 Windows Tauri 开发构建，发布前复测安装版和便携版。

## 任务 1 · 导入现有贴吧采集文件

修改 import-tieba.ts，新增 import-tieba-bundle.ts 和 apps/desktop/test/import-tieba-bundle.test.ts。先独立交付采集数据到预览的路径。

~~~ts
export function readTiebaBundle(
  threadFile: File, images: readonly File[],
  content: ImportOptions['content'], signal: AbortSignal,
): Promise<ResolvedImport>;
~~~

- [ ] 写 `acceptsSkillThreadJson`、`reportsExactMissingPage`、`reportsUnknownAuthorAndAmbiguousImage`、`ignoresMachineLocalPaths`。覆盖不含每楼作者 ID 的合法旧归档、有明确非楼主 ID 的楼层、成功页 [1, 3]、重名图片和包含绝对路径的 local 字段。
- [ ] 跑 `import-tieba-bundle.test.ts` 与现有 `import-tieba.test.ts`，记录新增用例失败。
- [ ] 抽出来源转换函数，让在线与离线共用。显示楼主、楼层和出处。用户单独选择本地图片，按 local 字段末尾的文件名匹配，重名与缺图显式报告。只读选择的 File 对象，沿用 20 MiB 单图片和 100 MiB 合计上限。旧包标注“楼主筛选来自采集文件”，已知不匹配楼层剔除。新增可选 capturedPages，存在时计算准确缺页，旧包只显示覆盖数量和页码未知。
- [ ] 重跑两份测试并提交 `feat: import Tieba capture files`。

## 任务 2 · 验证并实现可见 WebView2 会话

新增 tieba_browser.rs、tieba-browser.ts 和 apps/desktop/test/tieba-browser.test.ts，按项目惯例注册 Tauri 命令。微软文档确认 WebView2 提供响应事件，贴吧页面实际数据以本机实验为准。 [WebView2 响应接口](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2_2)

~~~ts
export type TiebaCaptureEvent =
  | { sessionId: string; kind: 'page'; page: number; totalPages?: number }
  | { sessionId: string; kind: 'closed' | 'denied' | 'timeout' };
export function captureTiebaThread(
  tid: string, onEvent: (event: TiebaCaptureEvent) => void,
  finish: Promise<void>, signal: AbortSignal,
): Promise<TiebaThread>;
~~~

- [ ] 用图文多页帖和纯文本帖验证页面正常打开，用户翻到第 2 页时取得该帖楼主 ID、页码、正文和图片引用。记录两个样本的 WebView2 运行时、页覆盖和复现步骤。明确窗口隔离与数据可达性。未达到门槛时，记录具体失败并交付任务 1 与任务 3 的文件入口。
- [ ] 验证通过后写 `rejectsWrongThreadAndOutOfScopeNavigation`、`ignoresClosedOrReplacedSession`、`keepsDistinctPageNumbers`。模拟第 1、3 页、另一个帖子响应、窗口关闭后迟到事件和重复页。
- [ ] 先运行用例复现缺口。为每个导入任务启动一个无编辑器桥接能力的可见窗口，按待导入帖匹配响应，传回归一化正文和页覆盖。收到全部页时自动完成。用户点击「用已采集内容预览」时触发 finish，返回已采集页供编辑器确认。窗口关闭、取消或超时移除监听并清理会话。会话输出只含导入数据，签名和 Cookie 留在浏览器。
- [ ] 重跑测试和两类授权样本，记录结果并提交 `feat: capture Tieba through a visible browser`。

## 任务 3 · 接线贴吧入口与 OCR

修改 SmartImportPanel.tsx 与 import-tieba.ts。总是提供「导入贴吧采集结果」，任务 2 通过后才显示「通过浏览器导入」。现有普通网页入口继续调用自己的适配器。

- [ ] 在 apps/desktop/test/import-tieba.test.ts 增加 `passesTiebaAssetsToExistingOcr`、`requiresPartialImportConfirmation` 和 `passesOnlyVerifiedOnlineOpFloors`。跑测试确认现有 OCR 提前拒绝与部分导入条件缺失。
- [ ] 读取入口允许 OCR 素材进入现有 OCR 流程。验证 OCR 图前、图后、仅识别文本三种位置，成功识别图与封面按既有规则处理。显示具体缺页和缺图，用户明确确认后才可部分入库。在线楼主以 ID 匹配，身份未知楼层在预览提示。记录翻页中、可预览和已取消状态。
- [ ] 实机依次验证采集文件、纯图、长图、OCR 重试、部分采集以及书库切换。重跑测试并提交 `feat: connect Tieba sources to import preview`。

## 任务 4 · 配置模型供应商和原生密钥

新增 ai-provider.ts、ai_provider.rs 与 apps/desktop/test/ai-provider.test.ts。集成项目现有应用设置持久化模块与 Tauri 命令注册。所有路由按 ID 查找，以职责隔离文本标签、视觉标签和 OCR。

~~~ts
export type AiProviderProfile = {
  id: string;
  name: string;
  protocol: 'deepseek' | 'openai-compatible';
  baseUrl: string;
  model: string;
  auth: 'bearer' | 'none';
  enabledCapabilities: Array<'text' | 'vision' | 'deepseek-ocr'>;
};
export type AiOperation = 'text-tags' | 'vision-tags' | 'ocr';
export type AiRoute = {
  profileId: string;
  method: 'chat' | 'vision-chat' | 'deepseek-ocr';
};
export type AiProviderSettings = {
  profiles: AiProviderProfile[];
  routes: Partial<Record<AiOperation, AiRoute>>;
};
~~~

- [ ] 写 `migratesDeepSeekDefaultRoutes`、`neverSerializesCredentials` 和 Rust 用例 `blocks_redirect_and_invalid_base_url`、`clears_key_on_destination_change`。覆盖不同配置同模型名、含 /v1 和 /api/v1 的前缀、重启后配置保留、HTTP 本机与云端的差异。
- [ ] 运行桌面与 Rust 用例确认失败。实现 Tauri 配置与凭据同步。默认从 DeepSeek 起步，专用 OCR 绑定官方主机。兼容端点以配置的 API 根路径追加 chat/completions，保留部署前缀。切换目标地址、认证方式或删除配置时清除关联 Key 和探测结果。已有 DeepSeek 会话 Key 如存在，只继承到固定官方配置。Key 遮罩在配置页面输入，输入清空后由原生返回布尔状态。
- [ ] 重跑用例并提交 `feat: configure AI providers and operation routes`。

## 任务 5 · 接入兼容聊天、视觉与 OCR

修改 import-api.ts 和 ai_import.rs。使用任务 4 的 Operation 与 Route。保留当前标签 ID 过滤和 OCR 不完整提示。

~~~ts
export type AiProbeResult = {
  capability: 'text' | 'vision' | 'deepseek-ocr';
  verified: boolean;
  detail: string;
};
export function probeAiRoute(
  operation: AiOperation, signal: AbortSignal,
): Promise<AiProbeResult>;
~~~

- [ ] 扩展 apps/desktop/test/import-api.test.ts 与 Rust mock transport 用例，加入 `usesSelectedProfileForEachOperation`、`fallsBackWhenJsonModeUnsupported`、`visionFailureKeepsTextRouteAvailable`、`neverRetriesAgainstAnotherProvider`。覆盖无 usage 响应、视觉拒绝和截断、401、402、429、超时和意外响应结构。
- [ ] 跑测试确认现有单供应商行为失败。兼容聊天请求使用普遍支持的非流式字段，供应商扩展字段按协议添加。标签提示要求 JSON 且复用候选过滤，显式返回不支持结构化模式时允许同配置一次回退。视觉 OCR 归一为当前 OCR 结果，失败保留原图。连接测试使用短文本或内置合成图，显示可能计费。探测结果按用途记录，文本成功只标记文本能力。
- [ ] 重跑用例。用 DeepSeek 官方和一个实际兼容目标分别完成标签测试，并用接受图像的目标验证视觉测试。记录供应商、模型、任务、结果和可用量字段，探测不使用用户文章。提交 `feat: route import AI through compatible models`。

## 任务 6 · 交付用户模型配置界面

新增 AiProviderSettings.tsx，修改 SmartImportPanel.tsx，增加 apps/desktop/test/ai-provider-settings.test.ts。接入任务 4 和 5 的接口。

- [ ] 写 `selectsIndependentProvidersForTagsAndOcr`、`requiresFreshConsentAfterProviderSwitch`、`disablesVisionWhenCapabilityUnavailable` 和 `handlesRestartWithoutStoredKey`。跑测试确认缺失行为。
- [ ] 提供 DeepSeek（https://api.deepseek.com）、OpenRouter（https://openrouter.ai/api/v1）、Ollama（http://localhost:11434/v1）与自定义兼容模板。模型 ID 支持手填。用户可选择 Bearer 或无认证的兼容端点。用户新增、编辑、删除配置并测试连接，逐项选择文本标签、视觉标签、OCR。切换目标使旧发送确认失效。费用未知时写“按该供应商计费”，已知 DeepSeek 专用 OCR 时沿用按页说明，有 usage 时显示实际用量。失败后保留预览和手工流程。
- [ ] 验收已有 DeepSeek 用户、其他平台同名模型、两种用途选不同供应商、自定义前缀、本机无密钥与重启后重新输入。重跑测试并提交 `feat: manage import AI providers in settings`。

## 集成交付

- [ ] 任务 1 → 3 形成采集文件入口。任务 2 的真实样本记录决定是否启用浏览器直链。
- [ ] 任务 4 → 5 → 6 形成多供应商入口。验收记录包含 DeepSeek 回归、兼容供应商的真实调用和分别配置标签与 OCR 的路径。
- [ ] 跑全量验证命令，审阅最终差异并列出失败或尚未完成的联调项。验证导入一篇真实授权样例后读回标题、原出处、正文、图片和标签。
- [ ] 计划估算为采集文件与界面 1–2 人日、WebView2 验证 1–2 人日、验证通过后的直链接入 3–5 人日、多供应商配置与联调 4–7 人日。根据样本与联通结果更新。
