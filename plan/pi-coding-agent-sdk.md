# Imagine 基于 Pi Coding Agent SDK 的写作 Agent 技术方案

> 2026-10-12 更新：Android 现已通过 Pi Agent Core 与 SQLite 适配完成独立迁移，支持桌面新版作品包往返。下文移动端仍沿用旧引擎/拒绝 Pi 包的描述属于 2026-10-09 桌面实施阶段，当前移动端边界以 [Android Pi 对齐记录](../spec/android-pi-alignment.md) 为准。

日期：2026 年 10 月 9 日。状态：桌面端 SDK 接入与本地自动化验证已实现；在线模型及实际长期使用验收待完成。具体实现、与设计的差异、测试结果见 [实施报告](pi-coding-agent-sdk-implementation.md)。下文保留设计与验收目标，不把待实测项目视为已通过。

Imagine 使用 `@earendil-works/pi-coding-agent` SDK 作为 Agent 执行与会话核心，复用 Pi 原生文件工具，通过扩展提供写作行为、作品上下文、版本记录与数据库同步。桌面界面、作品组织和编辑体验继续由 Imagine 提供。

本方案取代此前以 `pi-agent-core` 为主的接入建议。设计依据为当前 Imagine 0.6.21 源码及 Pi [v1.1.0 发布版本](https://github.com/earendil-works/pi/releases/tag/v1.1.0)。Pi 旧仓库 `badlogic/pi-mono` 当前指向 `earendil-works/pi`；实施时固定 SDK 版本和依赖锁文件，以对应版本的公开 API 为准。

## 已确认的技术决策

| 编号 | 决策 | 对实现的影响 |
| --- | --- | --- |
| D1 | 使用完整 Coding Agent SDK | 复用会话、工具、事件、资源加载、分支与压缩机制，不自建另一套循环 |
| D2 | 复用 Pi 原生基础工具 | 采用 read、grep、ls、find、edit、write；不要求保留旧工具名称、参数和实现 |
| D3 | 使用写作系统提示词 | 替换默认编程角色，显式配置作品上下文、风格指引和写作技能 |
| D4 | 用扩展 Hook 做版本与同步 | 原生工具修改文件，Imagine 在执行前后记录快照与同步数据库 |
| D5 | 不保留手动编辑覆盖保护要求 | 不根据模型此前观察的文件 revision 阻止新写入；版本用于回看与恢复 |
| D6 | Pi 管理新会话的权威历史 | Imagine SQLite 保存关联、索引和展示投影，不反向重建一套模型历史 |
| D7 | 保持自然写作交互 | 讨论时不自动写作品；明确要求修改时直接执行，不增加逐次确认 |
| D8 | 分阶段替换桌面 Agent | 桌面新 Session 统一使用 Pi；旧 Session 封存只读，删除桌面旧执行链路；移动端独立处理 |

Pi 原生 edit 的文本匹配失败仍然是正常工具错误，D5 不要求取消工具自身的匹配规则。路径访问范围、文件版本记录和数据库恢复也不属于被取消的并发编辑保护。

## 目标与范围

本次迁移的目标是减少通用 Agent 代码维护，让写作能力可以通过提示词、技能与扩展持续演进。Pi 提供执行基础，模型选择、作品上下文和写作方法仍决定实际创作质量。

第一阶段交付桌面端 SDK 接入、原生工具、写作提示词、完整会话展示、版本回滚、Hook 同步与恢复，以及现有模型配置兼容。

章节记忆、人物事实库、多稿比较、专业审阅技能、生成中的补充输入属于后续增强。SDK 提供相关扩展基础，不意味着这些产品能力会随安装自动完成。第一阶段不引入多 Agent、完整 CLI、任意第三方扩展或移动端 Node 运行环境。

## 当前代码与迁移边界

当前 Agent 的主要链路为 Renderer → Preload/IPC → Service → providers → DomainStore.executeTool → 文件与 SQLite。工具执行、历史重建和版本提交紧密相连，需要拆开这些职责。

| 当前模块 | 当前职责 | 新方案 |
| --- | --- | --- |
| [service.cjs](../src/main/service.cjs#L78) | 自研循环、停止、继续、事件、自动命名 | 保留应用服务入口；可执行会话全部委托 SDK；删除桌面旧循环 |
| [providers.cjs](../src/shared/providers.cjs#L32) | 原生协议历史重建、流解析、预算和错误 | 新会话使用 SDK 模型层；抽取可复用的配置、诊断和写作上下文规则 |
| [tools.cjs](../src/shared/tools.cjs#L14) | 五个自研文件工具 | 桌面使用 Pi 原生工具；共享旧工具只供尚未迁移的移动端使用 |
| [domain.cjs](../src/shared/domain.cjs#L253) | 消息、运行、工具回执、版本和回滚 | 拆出作品领域服务与版本同步；Pi 会话不经过旧 executeTool |
| [store.cjs](../src/main/store.cjs#L74) | 文件与数据库事务、恢复、项目同步 | 保留作品存储；增加接收磁盘变更的版本提交接口 |
| [state-database.cjs](../src/main/state-database.cjs#L40) | SQLite 增量持久化 | 增加 Pi 会话关联、展示索引和待完成同步记录 |
| [project-watch.cjs](../src/main/project-watch.cjs#L1) | 外部文件变更发现与定期同步 | 作为 Hook 之外的同步入口与恢复补充 |
| [system.md](../prompts/system.md#L1) | 小说创作角色和工作规则 | 保留写作语义，替换旧工具说明并接入 SDK ResourceLoader |
| [app.js](../src/renderer/app.js#L832) | 运行事件和对话展示 | 通过适配层消费 SDK 事件，保留流式合并和按需加载 |
| [mobile-agent.cjs](../src/shared/mobile-agent.cjs#L41) | 移动端独立执行循环 | 首期保持原实现，避免共享数据格式使其误恢复 Pi 运行 |

当前提示词中的“先理解作品、明确区分设定与建议、按用户要求修改、核对实际结果”等规则继续保留。旧工具的参数、精确输出格式和陈旧版本拒写测试不作为新引擎的兼容要求。

## 总体架构与数据归属

```mermaid
flowchart TD
  UI[Imagine 对话 编辑器 预览] --> IPC[Preload 与 IPC]
  IPC --> HOST[PiSessionService]
  HOST --> SDK[Pi Coding Agent SDK]
  SDK --> MODEL[模型服务]
  SDK --> TOOLS[Pi 原生文件工具]
  TOOLS --> FILES[作品文件]
  SDK --> SESSION[Pi 会话文件]
  SDK --> EXT[Imagine 内联扩展]
  RES[写作提示词 风格与技能] --> SDK
  EXT --> SYNC[版本与同步服务]
  FILES --> SYNC
  WATCH[文件监听与启动恢复] --> SYNC
  SYNC --> DB[Imagine SQLite]
  SDK --> BRIDGE[事件与展示适配]
  BRIDGE --> DB
  BRIDGE --> UI
```

SDK 在 Electron 主进程中运行，使用 `createAgentSession()` 创建会话。扩展以随应用发布的内联工厂注册，不要求用户另外安装插件。首期维持每部作品最多一个运行，避免界面和版本归属变复杂。

| 数据 | 权威来源 | 其他存储的作用 |
| --- | --- | --- |
| 当前正文、背景、大纲与 style.md | 作品文件 | SQLite 文档镜像用于列表和预览，可由文件重建 |
| 用户和模型消息、工具结果、分支与压缩记录 | Pi SessionManager 管理的会话文件 | SQLite 保存搜索和显示投影，可重建，不构造模型上下文 |
| 文件版本、回滚信息、同步状态 | Imagine SQLite | 与作品文件协调，恢复时以明确的快照和磁盘状态核对 |
| 作品目录、会话标题、选中状态、引擎关联 | Imagine SQLite | 应用元数据，不交给模型会话推导 |
| 模型密钥 | Imagine 的系统加密存储 | 运行时注入 SDK，不复制到会话、索引或作品包 |

Pi 的 SessionManager 负责有效分支与模型上下文；只赋值 `session.agent.state.messages` 不能替代其持久历史。本方案让它承担新会话管理，避免双向同步两套会话树。[SDK 会话管理](https://github.com/earendil-works/pi/blob/v1.1.0/packages/coding-agent/docs/sdk.md#session-management)

建议把 Pi 会话文件放在 Imagine 管理的应用数据目录，按作品分组。SQLite 记录逻辑 Session ID、Pi Session ID、存储位置、引擎及格式版本。作品重命名或移动时更新关联，不依赖 cwd 推导新身份，也不丢失旧会话。

备份和作品导出需要同时覆盖作品文件、相关 Pi 会话文件及 Imagine 元数据，并剔除密钥和机器私有路径。备份应在运行静止且同步完成后协调生成；跨文件存储不能按单个 SQLite 快照宣称整套数据一致。首期不要求移动端能继续执行 Pi 会话，导入遇到该格式应明确只读或拒绝，不得静默降级损坏历史。

## 模块设计

以下模块名是建议的实施划分，不表示文件已经创建。

| 模块 | 建议位置 | 职责 |
| --- | --- | --- |
| PiSessionService | `src/main/agent/pi-session-service.mjs` | SDK 初始化、会话关联、运行控制与资源释放 |
| WritingResourceLoader | `src/main/agent/writing-resources.mjs` | 写作提示词、style 快照、技能、上下文文件与资源来源控制 |
| WritingExtension | `src/main/agent/extensions/writing.mjs` | 动态写作上下文和后续写作领域行为 |
| VersionSyncExtension | `src/main/agent/extensions/version-sync.mjs` | 工具前后 Hook、版本关联、同步失败上报 |
| VersionSyncService | `src/main/version-sync.cjs` | 前后快照、SQLite 提交、监听去重、恢复与回滚 |
| PiEventBridge | `src/main/agent/pi-event-bridge.mjs` | SDK 事件转换、稳定条目 ID、展示投影更新 |
| PiModelAdapter | `src/main/agent/pi-models.mjs` | 模型配置映射、凭据注入、供应商差异和预算 |

桌面只保留 Pi 执行入口。应用服务先检查会话是否只读，旧会话不再初始化模型、构造上下文或恢复执行。历史展示仍能读取原始记录。SDK 的类型和生命周期收敛在接入目录中，不直接传播到 Renderer 和移动端。

## 写作提示词与上下文

### 替换编程角色

使用 ResourceLoader 的 `systemPromptOverride` 替换默认编程角色。当前 SDK 构建代码会在存在自定义 prompt 时跳过默认 coding 前缀和默认规则，但仍可能拼接配置的附加指令、上下文文件、技能与 cwd。因此同时配置附加指令、context files 和 skills 的来源。[官方示例](https://github.com/earendil-works/pi/blob/v1.1.0/packages/coding-agent/examples/sdk/03-custom-prompt.ts)、[构建实现](https://github.com/earendil-works/pi/blob/v1.1.0/packages/coding-agent/src/core/system-prompt.ts)

应用使用独立 agentDir 和显式资源配置，避免自动混入用户全局 Pi 环境中的编程指令、扩展或认证。可使用自定义 ResourceLoader，或在 DefaultResourceLoader 上做明确覆盖。

需要动态调整时使用 `before_agent_start` 的结构化提示词选项；确需完全控制最终文本时才采用完整覆盖。`session.systemPrompt` 是只读视图，不通过修改它配置角色。

### 四层写作内容

| 层次 | 内容 | 生命周期 |
| --- | --- | --- |
| 基础规则 | 创作助理身份、讨论与修改边界、事实与建议区分、正文不夹带操作说明 | 随应用发布，版本化管理 |
| 作品指引 | 作品信息、目录约定、style.md | style 在 Session 首次有效发送时快照并持久化 |
| 当前任务 | 当前文件、选中文本、这次的目标和局部资料 | 与本次输入一起保存；之后切文件不改历史上下文 |
| 写作技能 | 续写、润色、结构诊断、人物动机或伏笔审阅规范 | 由 SDK 技能机制按需加载 |

首期继续按需读取作品文件，不把整部小说直接塞入系统提示词。旧 `system.md` 中的 Search、Read 等参数说明改为 Pi 的真实 schema；仅启用实际需要的工具，确保提示词与能力一致。

style 快照是新会话初始化元数据，应通过 SessionManager 可持久化的自定义条目等公开机制保存；SQLite 只保留展示索引或缓存。编辑重发沿用同一 Session 的风格快照，新建会话读取最新 style。

### 压缩与作品记忆

复用 SDK 的压缩机制，首期显式关闭自动压缩以保持当前“超限提示且不静默丢历史”的体验。后续启用时增加可见状态和写作摘要规则，覆盖已确认设定、当前任务、采纳决定、候选方案与未解决问题。原始记录继续保留。

会话摘要与作品事实索引分开。人物、时间线、章节摘要和伏笔记录需要来源及文件版本，原文变化后更新或失效；自动摘要不能替代已确认正文。此部分作为后续写作功能，不捆绑基础迁移。[SDK 压缩机制](https://github.com/earendil-works/pi/blob/v1.1.0/packages/coding-agent/docs/compaction.md)

## 原生工具与扩展

新会话启用 `read`、`grep`、`ls`、`find`、`edit`、`write`，接受 Pi 原生的搜索、分页、截断、匹配与返回格式。无需实现与旧工具的一对一协议兼容。[工具工厂与清单](https://github.com/earendil-works/pi/blob/v1.1.0/packages/coding-agent/src/core/tools/index.ts)

第一阶段采用顺序执行，便于关联每次修改的前后状态。bash、任意第三方写入工具和 MCP 暂不启用；以后确有需求时，再扩展文件变化捕获和版本粒度。

`cwd` 仅确定工作目录，不是访问隔离。保持当前作品范围时，在执行前对规范化目标及真实路径执行相应约束，包括读取和搜索路径；不把这项需求写成“设置 cwd 就完成”。范围检查不比较旧 revision，也不因文件被用户手动改过而拒绝写入。

使用 SDK 的 `pi.on("tool_call", ...)` 与 `pi.on("tool_result", ...)`。不要再覆盖 SDK 已安装的底层 beforeToolCall/afterToolCall，否则会破坏扩展链。扩展可以内联注册，随应用一起发布。[扩展示例](https://github.com/earendil-works/pi/blob/v1.1.0/packages/coding-agent/examples/sdk/06-extensions.ts)、[SDK 工具 Hook 实现](https://github.com/earendil-works/pi/blob/v1.1.0/packages/coding-agent/src/core/agent-session.ts)

## 文件版本与数据库同步

### 正常写入链路

```text
Pi 生成 edit/write 调用
  → tool_call
      解析目标路径
      保存修改前快照与 pending 记录
  → Pi 原生工具修改文件
  → tool_result
      读取实际文件状态
      SQLite 事务提交版本、文档镜像和同步记录
      标记 pending 完成
      通知界面更新
  → SDK 保存工具结果并继续运行
```

版本服务不要求复用 `DomainStore.executeTool()`，也不把旧的 observed revision 检查搬进 Hook。新写入发生在 Pi 工具中，Imagine 接收结果并维护版本与索引。

前快照保存失败时，执行前 Hook 返回阻止结果，避免产生无法记录的新修改。快照用于回滚，不是要求用户确认。工具无实际内容变化时不创建重复版本。

建议持久记录以下逻辑字段，具体可映射到现有 records/blobs 或新增表：

| 记录 | 核心字段 |
| --- | --- |
| PendingFileChange | projectId、piSessionId、runId、toolCallId、toolName、path、beforeBlob、beforeExists、status、createdAt |
| FileVersion | changeId、path、beforeBlob、afterBlob、beforeExists、afterExists、来源、工具关联、时间 |
| SyncOutcome | operationKey、toolOutcome、syncStatus、error、changeId、关联的 Pi 条目 ID |

operationKey 使用会话、运行和工具调用的稳定身份组合，重试同步时保持不变。内容可按 hash 去重。创建文件的 before 状态记录为“不存在”，不能用空字符串混同。

### 失败与退出后的恢复

文件写入和 SQLite 更新不是同一个事务。Hook 方案采用前快照、pending 和补同步来恢复一致性，不承诺任何崩溃点都具备“工具恰好执行一次”的效果。

| 情况 | 处理 |
| --- | --- |
| Pi 工具成功且文件改变 | 保存版本、更新镜像并完成 pending |
| Pi 工具失败或被取消 | 仍检查实际文件；可能发生写入后才观察到取消 |
| 文件已改变，后置 Hook 未执行就退出 | 启动时读取 pending 与文件，补版本和同步，标注恢复来源 |
| 版本已提交，Pi 工具结果尚未记录 | 根据调用身份和已保存结果补齐 SDK 历史，不重新写入 |
| pending 存在但无法确定是否执行 | 保存已知前快照和当前状态，标注未知；不据此猜测成功或盲目重放 |
| 数据库同步失败 | 保留待同步状态，终止后续写入并提示；恢复后只补同步 |

收尾同步使用独立的有界生命周期，不能因为模型 signal 已取消就跳过。进程被强制结束时，后置事件不可能代替启动恢复。断电级持久性还需单独验证 SDK 文件写入和本地存储策略，不能用正常退出测试代替。

SDK 的 tool_result handler 抛错会被扩展运行器捕获并上报；要显式设置同步失败状态并调用受支持的停止入口，下一次 tool_call 也应检查该状态。不能以一个 throw 假设文件回滚或整个 Agent 已停止。[扩展错误处理](https://github.com/earendil-works/pi/blob/v1.1.0/packages/coding-agent/src/core/extensions/runner.ts)

### 文件监听与回滚

手动保存、版本恢复和外部文件变化进入同一 VersionSyncService。某文件处于已登记的工具修改期间，监听器暂缓为它单独建立版本；Hook 完成后按实际内容去重，避免一次写入生成“AI 修改”和“外部修改”两条重复版本。

现有 `syncProject()` 的读取、缓存和变更发现可以复用，但其 external 同步记录不直接提供每次工具修改的全部回滚信息，需要增加 before/after、changeId 和调用来源。[现有同步实现](../src/main/store.cjs#L330)

回滚把选定历史内容恢复到文件，再同步当前镜像，并记录恢复操作。对话分支与作品版本相互独立：编辑重发或切换会话分支不会自动回滚正文。并发外部编辑下，版本表示实际捕获的前后状态，不宣称精确归属每个中间修改者。

## 会话生命周期与界面适配

### 创建和运行

PiSessionService 的主要流程是：读取作品与 Session 关联 → 创建或打开 SessionManager → 注入模型、资源和内联扩展 → 建立事件订阅与扩展绑定 → 接收用户消息 → 等待 SDK 与本地同步收尾。

按当前版本的 `bindExtensions` 合同配置错误回调、生命周期与必要的 UI 桥接，让 `session_start` 等启动逻辑执行。内置写作和同步扩展不依赖终端弹窗。扩展资源重载或 SessionRuntime 替换会话对象时，重新订阅并清理旧引用。[绑定与生命周期实现](https://github.com/earendil-works/pi/blob/v1.1.0/packages/coding-agent/src/core/agent-session.ts)

不把 `session.prompt()` 返回或一次 `agent_end` 当成业务成功。SDK 可能还有自动重试、恢复或排队输入；以 `agent_settled` 判断 SDK 已停止自动继续，再结合模型终态、取消状态和本地同步状态确定 UI 结果。[SDK 事件说明](https://github.com/earendil-works/pi/blob/v1.1.0/packages/coding-agent/docs/sdk.md#subscribing-to-events)

### 展示投影

PiEventBridge 将文本、思考、工具和状态事件映射到现有 Renderer。会话条目使用稳定 ID，历史详情按需加载，流式更新保留批量刷新。

SQLite 索引可以在事件到达时更新，但事件通知不等于会话文件已经落盘。运行静止及重新打开会话时，对照 SessionManager 的真实条目校正索引。索引丢失只影响展示，不改变模型上下文。

当前会话标题、作品关联、选中状态和自动命名仍属 Imagine。命名任务沿用轻量服务或经模型适配器单独请求，不能污染作品会话历史。删除会话同步处理 Pi 会话文件及索引，并继续保留作品文件和版本历史。

### 停止与继续

停止调用 SDK 的取消能力并等待收尾，不撤销已完成写入。再次运行前先完成同步恢复，区分模型重试、未完成工具恢复和用户新输入。

SDK 会话恢复不自动保证外部文件副作用不会重放。对“版本已保存但 toolResult 缺失”等情况，使用 SessionManager 支持的条目操作补齐正确分支；不得直接编辑 JSONL 字符串或只改 agent.state.messages。具体补齐 API 和崩溃点行为列为 P1/P2 的验证门槛。

### 编辑重发和补充输入

编辑最近用户消息时，通过 SDK 的分支机制从该消息之前建立新的有效路径，保留原分支；来源 style 快照保持一致，正文文件不自动恢复。必须验证真正进入请求的消息不含被替换的后续回复和工具结果。

首期保留当前生成期间的输入交互。后续可开放 SDK 的 steer/followUp，明确补充要求在何时生效，并补充持久化和重启去重。队列能力不等于中断撤销已执行文件操作。

## 模型配置与运行限制

优先经 SDK 的 ModelRuntime 和 Pi 模型适配层使用现有配置。保留 Imagine 的模型设置 UI、手填模型 ID、获取列表和 safeStorage 密钥管理；在运行时显式注入当前 provider 的凭据，避免写入默认全局认证文件。

对不兼容的模型，使用受支持的自定义 provider/兼容选项；确有必要时单独包装旧传输实现，但不因此保留一套新会话历史构建器。未验证的 provider 必须完成 Pi 适配与验证后启用，不回退到旧执行器。[模型库能力](https://github.com/earendil-works/pi/blob/v1.1.0/packages/ai/README.md)

| 验证对象 | 检查点 |
| --- | --- |
| OpenAI 与 Anthropic 协议 | 工具调用与结果配对、消息块顺序、思考与签名字段 |
| DeepSeek | 思考开关、reasoning_content 和多轮历史回传 |
| Kimi | 不同模型的输出额度字段、reasoning_effort、流式 usage 与端点区别 |
| GLM 与用户自定义端点 | 参数兼容、模型目录、流式返回和错误行为 |
| 通用网络 | HTTPS、带鉴权跳转限制、取消、超时、完整响应字节上限 |

初期以现有上限作为兼容基线：24 轮模型调用、64 次工具调用、单次请求 15 分钟、单次运行 1 小时、模型传输响应 20 MB。SDK 内部重试也计入运行预算；辅助命名、未来压缩等调用需独立统计并有上限。

### Token 与上下文统计（2026-10-09 补充）

桌面以 `AgentSession.getContextUsage()` 为上下文占用来源，`getSessionStats()` 为会话累计已报告消耗来源；累计统计包括旧分支，不作为窗口占用。尚未发送的草稿和流式正文/思考用 SDK 公开 `estimateTokens()` 补充。供应商返回用量后由 SDK 决定上下文基线，未报告部分不伪造为精确值。

空闲会话用权威 JSONL 的内存副本创建 SDK Session，在禁用网络的预览模型处测量，让 SDK 自己准备实际 prompt、cwd 和原生工具声明；不修改真实会话或数据库。按会话版本、模型、运行状态及 SDK 条目数/叶节点缓存基线，连续输入只计算草稿增量。运行中直接读取实际 Session。

窗口和最大输出从当前 SDK model 读取，该 model 仍由 Imagine 的模型配置注册。自动输出收紧和超限拒绝属于应用策略，UI 与实际请求共用同一预算函数。压缩后 SDK 返回 null 时，UI 显示待确认，发送前使用 SDK `estimateTokens()` 对实际上下文兜底；不得将未知视为零。连接测试和命名请求也使用 SDK 估算，但不写入创作会话的累计消耗。

传输适配需收集 JSON/SSE usage：OpenAI 的 prompt_tokens 包含缓存，映射 SDK input 时扣除 cacheRead；Anthropic 的 input_tokens 不包含缓存，另计 cacheRead/cacheWrite。reasoning 属于 output 的子集。完整报告存入 assistant.usage；部分报告用 SDK `appendUsage()` 保存已知消耗，避免成为错误的上下文基线。失败或取消后保留已经收到的用量。旧版本未记录的缓存明细不能补造，界面提示累计值可能不完整。

20 MB 计量应包含协议帧、思考和工具参数，不用最终正文长度替代。Hook 的 provider_stream_event 不是原始 HTTP 字节，不能据此直接证明满足该限制。若当前 SDK 公开传输配置无法达到等价计量，先补模型适配并作为显式验收项处理，不保留桌面 Legacy 执行路径。

保留 length、过滤、拒绝、断连、超时与用户停止的区分。Pi 已防止执行 length 响应中的工具，但其后续恢复策略可能不同；通过 SDK 配置和扩展落实 Imagine 的失败提示与停止策略，不能把有文本的截断回复当作成功。[循环实现](https://github.com/earendil-works/pi/blob/v1.1.0/packages/agent/src/agent-loop.ts)

## 迁移与旧会话封存

按 2026-10-09 的后续决定，桌面端取消双引擎兼容。Session 持久记录 engine、SDK 版本、格式版本及存储关联；所有新建 Session 使用 Pi。旧会话保留原始消息、思考、工具回执、正文与版本，写入 archivedAt 和 archiveReason，并在界面标为“已封存”。无 engine 或 Legacy 标记的旧会话，包括空会话，均只读。未知引擎也禁止执行。

归档会话不能发送、继续失败/中断任务、编辑重发或重命名。界面隐藏输入区、重试与编辑入口，并提供“新建对话”；主进程在读取密钥、同步文件或修改消息之前拒绝执行。会话可正常查看和删除，作品正文编辑及版本恢复仍是独立操作。升级前未结束的旧请求标记中断，不重放工具。

新建对话共享作品当前文件，不继承旧会话的模型上下文，也不自动转换旧历史。启动迁移、旧作品重新打开、完整备份恢复都保持归档状态。删除最后一段对话时生成一个新的 Pi 会话。

删除桌面旧 Agent 循环、旧上下文拼装入口、旧工具桥接和引擎回退配置。仍由移动端使用的共享旧执行实现保留；Pi 继续复用供应商 HTTP/SSE 传输、预算及错误诊断。数据库遇到 Pi 或归档会话时升级为格式 2；已有格式 1 数据库先通过 VACUUM INTO 保存 `.pre-pi.bak`，旧程序拒绝打开新格式。备份不包含升级之后产生的内容。

## 工程与分发

Imagine 主进程目前为 CJS。SDK 接入使用独立 ESM 文件并通过动态 import 加载；不为此全项目改模块制。需要核对 SDK 的 Node 要求、Electron 内置运行时、原生或动态依赖及 ASAR 资源路径。

SDK、内联扩展、提示词和技能随应用发布；更新 electron-builder 文件规则并在安装后的应用中验证加载。生产环境不依赖全局安装的 pi 命令，也不要求用户有源码目录。

固定依赖和 lockfile；每次 SDK 升级执行适配测试并保留许可声明。桌面接入不构成移动端兼容证明，移动端生命周期、原生网络和持久化仍按独立计划验收。

## 实施阶段

以下投入是熟悉当前代码的工程师的粗略估计，包含相应验证；P0 至 P4 暂按 12–22 个工作日规划，P1 后根据实际 SDK 边界重新估算。

| 阶段 | 主要产出 | 完成条件 | 估计 |
| --- | --- | --- | --- |
| P0 确定接口和数据边界 | Session 归属、原生工具行为、索引结构、固定样本 | 本方案需求映射到模块和验收，不保留双向历史重建 | 1–2 天 |
| P1 SDK 最小接入 | 独立会话、写作 prompt、原生工具、内联 Hook、基本 UI 桥接 | 隔离作品完成读取修改；会话可重开；版本可回滚；写后同步前退出可识别 | 2–3 天 |
| P2 会话和文件恢复 | Pi 索引、分支、pending 恢复、监听去重、旧会话只读归档 | 故障点逐个验证；已确认写入不重放；无法判定的结果明确呈现 | 4–7 天 |
| P3 模型和分发 | 模型配置映射、参数与错误、预算、Electron 包 | 协议模拟通过；目标模型实测通过；安装包可独立运行 | 3–6 天 |
| P4 小范围切换 | 新 Session 统一 Pi、归档入口、完整回归报告 | 真实作品副本试用、长会话性能与中文输入通过；旧数据可读可恢复 | 2–4 天 |
| P5 写作能力增强 | 技能、章节摘要、事实来源、候选稿、审阅等 | 每项有固定任务和作者采纳评价，独立发布 | 另行拆分 |

P1 优先解决四个问题：自定义写作 prompt 是否真实进入请求；Hook 是否覆盖正常、失败和取消结果；SDK 会话是否能与版本状态协调恢复；现有模型是否能经公开接口接入。某项需大量修改 Pi 内部实现时，先缩小首批能力或 provider 范围，不用继续堆积适配层掩盖问题。

所有读写试验使用隔离作品副本；如需与历史版本对照，使用独立应用数据目录及相同起始内容的两个作品副本。

## 验收矩阵

| 编号 | 要求 | 验收依据 |
| --- | --- | --- |
| A1 | 写作角色生效 | 检查实际模型请求：无默认 coding 角色、无意外全局指令，工具与提示词一致 |
| A2 | 原生工具可用 | read 分页、grep 定位、ls/find、edit、write 多轮工作正常；接受新 schema |
| A3 | 不做旧版本拒写 | 文件被手动改过时不因旧 observed revision 拒绝；保留原生匹配规则 |
| A4 | 讨论与修改边界 | 纯讨论不写作品；明确修改直接执行，无额外逐次确认 |
| A5 | 文件版本正确 | 新建、修改、无变化、失败但文件已变均有正确记录，回滚更新磁盘和界面 |
| A6 | 同步可恢复 | 前快照失败不写；写后退出可补同步；监听不重复建版本；同步失败停止后续写入 |
| A7 | 会话来源唯一 | 删除并重建 SQLite 展示索引不改变 Pi 消息、分支及模型上下文 |
| A8 | 中断不盲目重放 | 模型流中断、pending 后退出、写后退出、版本提交后退出、最终状态前退出逐点验证 |
| A9 | 编辑重发正确 | 新有效分支不含被替换消息后的结果；原分支保留；正文不随分支自动回滚 |
| A10 | style 和位置稳定 | 首次发送快照、重启、续跑、编辑重发、切文件保持预期上下文 |
| A11 | SDK 生命周期正确 | 自动重试后才结束；取消与同步异常分别呈现；重载、切换和释放无重复事件 |
| A12 | 模型与预算兼容 | 真实 payload、思考历史、usage、length/过滤/拒绝/断连、超时与字节上限 |
| A13 | UI 与性能 | 流式展示、工具详情、版本预览、命名；长会话切换、空闲输入和中文输入 |
| A14 | 兼容与备份 | 旧会话只读且不能恢复执行；新建对话使用 Pi；新格式不被旧应用或移动端误执行；导出包含会话与版本且无密钥 |
| A15 | 分发可运行 | ESM 加载、扩展资源、provider 动态依赖和安装后模型调用 |

复用现有 service、providers、store、style-guide、timeline 和 desktop-performance 测试中仍适用的行为场景。涉及旧工具参数和陈旧版本拒写的测试仅用于移动端共享实现；桌面旧执行器测试由 Pi 集成与归档回归替代；新引擎根据本矩阵建立有意义的集成及故障恢复测试。

验证报告分别记录静态接口核对、自动测试、安装包验证、真实模型和实际写作体验。写作质量另用固定任务评估事实矛盾、无关修改、文风保持、采纳率、token 与耗时；SDK 接通不能代替质量验收。

## 实施前需要验证的接口边界

这些是 P1/P2 的验证项，不阻碍采用 SDK 的技术方向：

- 通过 SessionManager 公开 API 补齐“外部修改已完成、toolResult 未记录”的正确分支，避免工具重放。
- SDK 发出展示事件、写入 JSONL 与 Hook 回调的顺序，以及各故障点恢复行为。
- 供应商的原始终态、完整响应字节上限和自动重试，能否经公开配置实现所需约束。
- 应用资源加载、扩展绑定和 Electron 分发，是否完全独立于用户全局 Pi 配置。
- 当前作品导出、移动端导入和旧应用识别新格式时的明确行为。

以上接口应在固定版本上验证，不根据方法名称推断语义。若 SDK 更换版本，先更新证据和相关验收，再调整实现。
