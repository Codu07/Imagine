# Pi 写作 Agent 实施报告

> 2026-10-12 更新：Android 现已通过 Pi Agent Core 与 SQLite 适配完成独立迁移，支持桌面新版作品包往返。下文移动端仍沿用旧引擎/拒绝 Pi 包的描述属于 2026-10-09 桌面实施阶段，当前移动端边界以 [Android Pi 对齐记录](../spec/android-pi-alignment.md) 为准。

日期：2026-10-09。对应 [技术方案](pi-coding-agent-sdk.md)。SDK 固定为 `@earendil-works/pi-coding-agent@1.1.0`，相关直接依赖与 `package-lock.json` 已更新。

桌面端所有新对话统一使用 Pi；旧会话已改为只读归档，桌面旧执行链路已删除。首次安装的示例作品、新建作品和无作品元数据的外部目录使用 Pi；已有旧作品中的空会话仍然归档。用户仍通过现有对话、文件预览、修改记录与回滚入口操作，不需要安装 Pi CLI。

这次完成了 P0–P2 的实现与本地验证，以及 P3/P4 的模型适配、打包、新会话切换、旧会话只读归档代码。P3/P4 中的真实供应商测试、实际安装后的长期试用及原生中文输入验收仍未完成。P5 的人物事实库、章节记忆、多稿比较和专业写作技能没有纳入此次实现。

## SDK 用量口径对齐（0.6.23）

新增 `src/main/agent/pi-usage.mjs`，桌面完全退出共享旧字符估算链路。上下文读取 SDK `getContextUsage()`；草稿和流式新增正文/思考调用 SDK `estimateTokens()`；累计消耗读取 `getSessionStats()`。窗口与最大输出取实际 SDK model，仍由 Imagine 的模型设置提供。自动输出分配属于 Imagine 策略，传输直接使用相同预算。连接测试和命名也采用 SDK 估算。

空闲预览在内存 Session 中让 SDK 准备系统提示、cwd、工具与当前分支，由不会联网、不会产生工具调用的预览模型捕获统计，不修改权威 JSONL 或 SQLite。基线按会话版本、模型及 SDK 条目/叶节点缓存，草稿连续输入只算增量。流式完成后停止额外计数，防止重复累计已入库回复。

OpenAI 输入缓存从 prompt_tokens 中拆出；Anthropic 将普通输入、缓存读取与缓存写入分别映射。JSON 与 SSE 的用量按绝对计数合并，reasoning 不重复加到 output。完整报告写入 assistant.usage；部分报告通过 SDK usage 条目保留已知消耗，不作为上下文基线。已报告的失败响应消耗仍保留。旧版本缺失的细分字段无法追溯补全。

界面区分上下文占用与写作会话累计消耗，悬停显示缓存细分和不完整报告提示；累计包含历史分支，不包含独立命名和连接测试。SDK 返回 null 时显示待确认，发送预算用 SDK 对实际消息估算兜底。SDK 估算不是精确 tokenizer，不保证与供应商计数完全相等。未展示费用，避免把适配器的零成本占位误认为免费。

本次 `npm test` **153/153** 通过，包含新增的 8 项用量集成测试：首轮预览/发送一致性、草稿和流式增量、无持久化副作用、缓存复用、历史分支和重启、缺失/部分/零报告、压缩后未知、自动输出实际 payload、OpenAI/Anthropic JSON/SSE 缓存及失败响应、运行中模型配置变化。语法与随包资源校验、桌面交互回归、Pi Electron 用量展示测试、移动端构建均通过。均使用隔离作品和模拟模型/本地响应，没有真实供应商 token 对账或原生输入法验收。

最新测试包位于 `release-v0.6.23/`，提供 macOS Apple Silicon DMG（152.7 MiB）和 ZIP（153.0 MiB）。51 个源码/提示词文件与构建快照、ASAR 一致；DMG/ZIP 中的 ASAR、可执行文件、Electron runtime 与搜索资源一致。ZIP 校验、DMG 只读挂载及 `hdiutil verify`、包内 Pi/归档/用量界面测试全部通过。核验记录见 `verification.json`、`packaged-pi-ui.json` 与 `SHA256SUMS`。未签名或公证，未替换已安装应用；0.6.22 发行物原样保留。

## 已实现的链路

```text
Renderer / IPC
  → Service 拒绝归档会话，只启动 Pi
    → Pi AgentSession / SessionManager
      → Imagine 注册的模型 provider → 现有受限 HTTP/SSE 传输
      → Pi 原生 read / grep / ls / find / edit / write
        → tool_call 保存前快照
        → 原生工具修改作品文件
        → tool_result 提交版本和文档镜像
      → Pi JSONL 历史 → SQLite 展示投影 → Renderer
```

| 模块 | 实际职责 |
| --- | --- |
| `src/main/service.cjs` | 归档执行拦截、Pi 启动、停止、标题生成 |
| `src/main/agent/pi-session-service.mjs` | SDK 创建与扩展绑定、打开/分支/继续、结果修复、会话镜像、收尾与释放 |
| `src/main/agent/writing-resources.mjs` | 隔离资源加载、自定义写作 prompt、关闭自动压缩与自动重试 |
| `prompts/writing-agent.md` | 写作规则、讨论与写入边界、原生工具说明 |
| `src/main/agent/pi-models.mjs` | SDK 公共 provider 注册、协议转换、流式通知、运行预算 |
| `src/main/agent/extensions/version-sync.mjs` | 原生工具的前后 Hook、路径约束、工具预算、同步失败停止 |
| `src/main/version-sync.cjs` | durable pending、前后快照、幂等补同步、启动恢复 |
| `src/main/agent/pi-event-bridge.mjs` | 从 Pi 分支重建 UI 投影，适配已有思考/文本/工具时间线 |
| `src/main/project-backup.cjs` | 协调导出正文、会话和版本的 ZIP 作品包 |
| `src/main/pi-environment.cjs` | 应用私有 Pi 目录、禁用工具下载、搜索依赖路径 |

主工程保留 CJS，SDK 模块使用 ESM 动态加载。没有修改 SDK 内部文件，没有另建一套新会话循环，也没有覆盖 SDK 自己的 beforeToolCall/afterToolCall。

## 写作配置与模型适配

- 独立的 `writing-agent.md` 替换默认编程角色；原 `system.md` 仅服务尚未迁移的移动端。
- 资源发现限定在 Imagine 的私有目录，关闭项目/全局扩展、默认上下文文件、模板与技能发现，只注册内联版本同步扩展。
- `style.md` 沿用首次有效发送快照，通过 Pi `imagine.style` 自定义条目持久化；编辑重发和继续执行沿用原快照，新对话读取新风格。
- 当前文件位置随本次输入保存，不随之后的界面选择改写。正文继续由工具按需读取。
- 自动压缩关闭，超出上下文预算提示错误；没有静默截断。自动网络重试也关闭，当前行为沿用显式“继续执行”。
- SDK 的公共 `ModelRuntime.registerProvider()` 注册 Imagine provider，使用现有 HTTP/SSE 传输器。此处是有意保留的兼容层，不是把 SDK 内置 OpenAI/Anthropic 传输直接视为已兼容。
- 保留原供应商设置、safeStorage 密钥管理、Kimi/GLM 参数规则与原生协议历史。原生 Anthropic 思考签名保存在 Pi 消息的协议元数据内，同协议同模型时原样发送。
- 24 轮、64 次工具、单轮 15 分钟、总运行 1 小时，以及包含流帧/工具参数的 20,000,000 字节限制继续有效。名称生成仍是独立、无工具、有超时的任务。
- 密钥只进入每次运行的传输闭包，不写 Pi auth.json、会话或作品包。

没有额外写一个空的 WritingExtension：当前写作语义由 ResourceLoader 和持久输入快照承载；后续确有写作领域事件时再增加扩展。当前未发布专业写作 SKILL 文件。

## 文件、历史和故障处理

Pi 原生工具实际执行文件操作，Imagine 不调用旧的 `DomainStore.executeTool()` 来代理新工具。取消了新引擎的 observed revision 拒写；保留 Pi edit 的文本匹配和作品路径约束。首期读写以 UTF-8 文本为范围，写入限制为 Markdown/TXT、200,000 字符，保持现有文档镜像与版本功能的容量边界。

每次写入以 `sessionId:messageId:toolCallId` 记录稳定身份。`messageId` 是逻辑任务身份，重试的临时 runId 不用于制造新的写入记录。

| 时点/情况 | 实际处理 |
| --- | --- |
| 前快照或 pending 提交失败 | 不执行原生写入，停止当前任务 |
| 文件处于 pending | 外部扫描暂缓同步，防止重复记录为外部变更 |
| 后置结果成功、失败或取消 | 都读取实际磁盘状态；实际改变才建版本 |
| 写后、Hook 前退出 | 启动时用 pending 前快照和磁盘补版本，执行结果标记未知 |
| 版本提交后、Pi 结果前退出 | 用已存结果补 Pi toolResult，不执行旧工具 |
| 有调用但没有可证明的结果 | 追加说明未知的错误结果；继续时让模型核对当前文件 |
| 后置数据库失败 | 保留 pending，主动停止 SDK；恢复时只补同步 |
| Pi JSONL 破损或末行不完整 | 保留原文件并报错，不忽略损坏行后继续追加 |
| 同作品另一对话被删除 | 仅处理被删除对话的 pending，不触碰正在执行的写入 |

“继续执行”通过 SDK prompt 发送一条明确的继续指令，复用同一有效分支。它不重放历史工具批次，也不恢复断开的网络流。这条指令在 Pi 历史内保留，在 UI 中仍归属于原用户任务。

文件版本继续使用已有历史、查看修改、回滚与整本恢复接口。停止、编辑重发都不自动恢复正文。回滚也支持恢复过程中捕获的文件删除。

SQLite 只保存新会话的展示投影；从 Pi 文件删除并重建 messages/agentRuns 索引不会重建或改变模型上下文。编辑重发使用 SessionManager 的分支 API；被替换分支保留在 JSONL 中，正文版本独立存在。

## 存储与备份

- 权威 Pi 会话：应用数据目录 `pi/sessions/<novelId>/*.jsonl`。
- 应用元数据：session 的 engine、piFormat、piSdkVersion、piId、piFile；SQLite 的 `piOperations` 是独立增量集合。
- 每次停止运行并完成收尾后，在作品目录 `.imagine/pi-sessions/` 保存会话镜像；作品移动同时保留这些文件。
- 已有数据库第一次持久化 Pi 或归档会话时，SQLite 格式升级为 2，并先用 `VACUUM INTO` 创建 `library.sqlite.pre-pi.bak`；已有外部作品数据库也有相应 `.pre-pi.bak`。新安装直接创建格式 2，无升级前备份。旧程序会拒绝格式 2，不会误读归档或 Pi 会话继续执行。
- “更多作品操作 → 备份完整作品”导出 ZIP，包含已登记正文、全部会话分支、版本、应用元数据；移除密钥字段及已知本机存储路径。当前未作为文档登记的非文本附件不属于此作品包的覆盖范围。
- 备份只能在该作品无运行时生成，且会先收尾同步。解压后使用“打开已有作品”恢复。
- 新包的 manifest 为版本 2、作品元数据为版本 3。移动端拒绝新包，也额外拒绝带 Pi engine 的旧格式包或执行请求。
- 删除 Pi 对话移除权威会话文件和作品镜像，保留正文与文件版本。移除作品仍沿用已有回收站机制。

镜像是正常收尾时的恢复副本，不能替代运行中的权威文件。恢复发现镜像缺少已索引的消息或已记录的文件操作时会拒绝使用旧副本。跨文件断电原子性仍不作保证；本次故障测试覆盖进程强杀，不代表物理断电测试。

## 旧会话只读归档

后续决定已落实：旧会话不再继续执行，也不转成 Pi 上下文。缺少 engine 或使用旧引擎的会话持久化 `archivedAt` / `archiveReason`；Renderer 收到 `readOnly`，显示“已封存”、历史消息、思考和工具记录，并提供“新建对话”。隐藏发送、编辑重发、重试入口，禁止重命名；删除对话仍保留作品文件与版本。

主进程在模型配置检查、密钥读取、磁盘同步之前拒绝归档发送；Store 的消息与重命名入口也会拒绝。启动、旧作品导入、完整备份恢复均保持封存，旧运行标记中断。归档不影响作品级编辑与版本恢复。

已删除 `Service.execute()`、旧上下文估算/拼装入口、`src/main/providers.cjs`、`src/main/tools.cjs` 和桌面旧引擎回退配置。新会话、示例作品、新作品、普通目录及删除最后一段对话后的替代会话，都在创建事务中标为 Pi。移动端仍使用共享旧实现；共享 HTTP/SSE 传输继续供 Pi 模型适配器使用。

旧会话记录保留在 SQLite，Pi 的消息树保存在 JSONL，两者不会混入同一执行历史。不能用旧版应用直接打开升级后的数据库。

## 验证结果

| 检查 | 结果与边界 |
| --- | --- |
| 变更前 `npm test` | 129/129 通过 |
| 本次归档变更 `npm test` | 145/145 通过；删除旧执行器专属测试，保留 Pi 集成场景，并新增 6 项归档测试 |
| `npm run check` | CJS/JS/MJS 语法与随包工具 SHA-256 校验通过 |
| 本地 HTTP OpenAI / Anthropic | 原生工具 schema、工具结果、签名历史和 usage 保存通过；没有请求外部供应商 |
| 4 个真实子进程 SIGKILL 点 | pending 后、磁盘写后、版本提交后、Pi 结果保存后均通过 |
| 错误/预算 | 截断响应不执行工具、20 MB 原始流限制、上下文超限、轮次/工具上限、超时、取消通过 |
| 数据与资源隔离 | 索引重建、分支、style、路径、全局/项目指令隔离、运行时密钥、完整备份恢复、删除与归档持久化通过 |
| `npm run test:desktop` | 原有 Electron 导航、详情懒加载、流式合并、布局、主题、模拟 composition 检查通过 |
| `npm run test:pi:desktop` | 隔离 Electron 中原生写入、中文流式显示、版本查看/回滚、包内搜索工具通过；另验证归档消息/思考展示、禁用入口与新建 Pi 对话 |
| `npm run mobile:build` | 构建通过；移动端继续使用原引擎 |
| `npm run pack` | macOS arm64 `.app` 生成成功；包内包含 SDK、写作 prompt、扩展、rg/fd 与许可证 |
| 针对 `.app/Contents/Resources/app.asar` 的 Electron 测试 | 包内 ESM/依赖加载和工具执行通过，起始 PATH 仅含系统目录；不是已安装应用的真实用户验收 |

主要回归文件为 `test/pi-agent.test.cjs` 和 `test/archived-sessions.test.cjs`；强杀夹具为 `scripts/pi-crash-fixture.cjs`；图形环境验证为 `scripts/smoke-pi-desktop.cjs`。测试使用临时作品、假模型或本地 HTTP 服务，没有使用真实作品和 API 密钥。

归档阶段的测试发行包为 0.6.22（macOS Apple Silicon）：`release-v0.6.22/Imagine-0.6.22-arm64.dmg` 和同目录 ZIP。50 个源码/提示词文件与构建快照一致；DMG/ZIP 内 ASAR、可执行文件、Electron runtime 及搜索资源一致。DMG 只读挂载与完整性校验、ZIP 校验及包内 Pi/归档交互测试通过。校验和与完整记录见同目录 `SHA256SUMS` / `verification.json`。包未签名或公证，未覆盖已安装应用。

## 对照原验收矩阵

| 要求 | 状态 |
| --- | --- |
| A1 写作角色与隔离 | 请求检查与污染样本测试通过 |
| A2 原生工具 | 六个工具的 SDK 接入通过；搜索依赖已随包提供 |
| A3 不做旧 revision 拒写 | 外部修改后直接写入，并记录实际前快照的测试通过 |
| A4 讨论与修改 | 提示词和执行链路已实现；假模型样本通过，真实模型对边界的遵守仍需评估 |
| A5–A10 版本、同步、会话、恢复、分支、快照 | 对应集成与强杀测试通过 |
| A11 生命周期 | 取消、同步失败、收尾与释放通过；自动重试关闭，未启用会话热重载/运行中切换 |
| A12 模型与限制 | 模拟 HTTP 与故障样本通过；Kimi/GLM/Anthropic/OpenAI 实际服务验收待完成 |
| A13 性能与输入 | 既有性能回归及模拟 composition 通过；长会话持续使用、真实中文输入法待实测 |
| A14 迁移与备份 | 旧会话归档、后端执行拒绝、备份恢复、移动端拒绝不兼容格式通过 |
| A15 分发 | macOS arm64 打包和包内代码执行通过；实际安装、真实模型使用与其他平台未验收 |

后续放量前应在作品副本上，使用实际供应商模型完成讨论、明确修改、停止/继续和长对话任务，并检查作者采纳情况。专业写作技能与作品记忆按 P5 单独规划。
