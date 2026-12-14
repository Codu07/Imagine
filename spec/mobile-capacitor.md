# Imagine 手机版设计方案

状态：设计基线；Android 首版已实现并生成 APK，真机验收待进行，详情见 [实施记录](mobile-implementation.md)。  
日期：2026-09-27。源码基线：当前工作区 `package.json` 标记为 0.6.4；工作区没有 Git 元数据，不能用提交号固定基线。  
范围：基于 Capacitor 的 iOS / Android 手机应用，保留 Electron 桌面版。本文件为设计基线；实际交付与未通过的验收项见 [实施记录](mobile-implementation.md)。

## 1. 目标与首版假设

让作者在手机上通过自然对话讨论、生成和修改小说，随时阅读、手动编辑文稿，并查看版本或回滚 AI 修改。作者资产保存在本机；AI 直接调用作者配置的模型服务。

用户已确认优先交付 Android APK，稍后提供手机验收。跨设备同步与发行方式沿用以下首版假设：

- 架构同时覆盖 iOS 和 Android；先交付 Android APK，保留 iOS 工程，iOS 构建与真机验证后续进行。
- 首版可独立于电脑使用，不要求自建服务器或账号；离线支持阅读、编辑、版本操作，生成需要网络。
- 首版通过文件包手动交换作品，不做自动同步、实时协作或同一作品的跨设备自动合并。
- AI 只承诺前台执行；切后台时尝试停止并保存，回到前台由作者点击“继续执行”。不承诺锁屏后持续生成。
- 使用已有 Web 技术和设计风格，不为迁移额外引入 React / Vue 或完整 Ionic UI 框架。
- 保留桌面端自选作品目录与外部文件监听；手机版采用应用内存储。

不纳入首版：后台无人值守写作、云端 Agent、自动上下文压缩、向量检索、多 Agent、全功能富文本排版、Word/EPUB 导出、付费订阅系统。语音输入使用系统键盘能力，不单独实现语音识别服务。

## 2. 源码依据与现有行为

以下为静态源码检查结果，不代表手机上的运行结论。旧设计文档包含尚未落地的检索、伏笔对象与历史工具名；迁移以当前源码为准。

| 当前入口 | 已确认行为 | 移动端处理 |
| --- | --- | --- |
| [`package.json`](../package.json) | Electron 44.4.5；现有构建面向 macOS arm64 | 增加独立 mobile 构建，不替换桌面发布链 |
| [`src/main/index.cjs`](../src/main/index.cjs) | IPC、窗口、原生目录选择、`safeStorage`、导出、单实例 | 保留桌面适配；移动端用 Capacitor 接入系统能力 |
| [`src/preload/index.cjs`](../src/preload/index.cjs) | `window.imagine` 异步命令与事件接口 | 提取应用服务契约，避免 UI 直接依赖 IPC |
| [`src/renderer/app.js`](../src/renderer/app.js) | 全局 UI 状态、整库刷新、Session 草稿在内存 | 拆分移动路由与状态；改成分页查询和增量刷新 |
| [`src/main/service.cjs`](../src/main/service.cjs) | 每作品一个任务；顺序工具执行；200 轮、200 工具、总 1 小时、单轮 15 分钟 | 抽取执行状态机，适配异步存储与生命周期 |
| [`src/shared/providers.cjs`](../src/shared/providers.cjs) | OpenAI / Anthropic、SSE、思考内容；移动端传入打包的 prompt | 共享协议逻辑；prompt 构建时打包，网络作为端口注入 |
| [`src/main/store.cjs`](../src/main/store.cjs) | JSON、文件 journal、版本、回执、迁移、回滚与冲突检查混合在一个类中 | 先提取规则，再实现 SQLite 存储，不能原样搬运 |
| [`src/main/project-files.cjs`](../src/main/project-files.cjs) | Node 文件系统、路径隔离、原子写入、目录树 | 手机用逻辑路径映射数据库文档 |
| [`src/main/search.cjs`](../src/main/search.cjs)、[`tools.cjs`](../src/shared/tools.cjs) | Write/Edit/Read/Search/List；普通文本搜索 | 保持工具协议、行号和截断语义 |
| [`docs/sessions.md`](../docs/sessions.md) | Session 独立对话、同作品共享文稿 | 手机保持同样的归属关系 |

现有 System Prompt 只附加作品名、当前路径和可选简介；不预先注入全文或目录。模型通过工具读取作品。完整有效 Session 历史进入上下文，超过预算明确报错，不静默裁剪。手机版保留这一合同，包括 DeepSeek 思考模式与协议回传。

## 3. 技术选择

采用 Capacitor 原生容器 + 本地打包的 HTML/CSS/JavaScript + 共享业务核心 + 原生适配层。Capacitor 使用系统 WebView，不提供 Electron 的 Node.js 运行环境。[官方架构说明](https://capacitorjs.com/docs)

| 能力 | 选择 | 约束 |
| --- | --- | --- |
| 容器与构建 | Capacitor 8 稳定系列、Vite、ES modules | 实施时核对兼容版本并锁定精确依赖；不依赖预发布版本 |
| UI | 原生 DOM/CSS、小型组件与路由模块 | 沿用现有 Markdown 渲染；隔离平台导航和桌面布局 |
| 业务存储 | 原生 SQLite | `@capacitor-community/sqlite` 为候选，必须先验证事务和版本兼容；它不是官方核心插件 |
| 密钥 | 自有薄插件封装 iOS Keychain / Android Keystore 加密存储 | Keychain 存密钥值；Android Keystore 持有加密密钥、密文放应用私有区 |
| 模型网络 | 自有窄接口流式网络插件 | iOS URLSession、Android 流式 HTTP 客户端；逐块转发、可取消 |
| 系统交互 | App、Keyboard、Network、Share、Filesystem 等插件 | 文件选择器另选维护中的插件或实现窄原生接口；不得假设 Filesystem 自带选择器 |
| 偏好 | Preferences | 只放主题等小配置，作品、对话、草稿在 SQLite |

原生插件保持最小职责：存储、密钥、网络、系统文件与生命周期。Agent、工具规则、上下文组装仍用 JavaScript 实现，避免两套业务逻辑。

版本、最低 iOS/Android 系统版本、Xcode/JDK/SDK 组合在 P0 验证后写入构建矩阵；本提案不承诺尚未测试的最低系统版本。插件许可证、发行依赖和升级成本一起检查。无需接入 Appflow 等商业构建服务。

## 4. 手机交互

### 4.1 信息结构

```text
作品列表 ── 新建 / 导入 / 回收站 / 设置
  └─ 作品工作台
       ├─ 对话：Session 切换、历史消息、输入框、任务状态
       └─ 文稿：目录、阅读、编辑、版本
```

进入作品后恢复上次页面、Session、文档及阅读位置。顶部显示作品名、返回和更多操作；“对话 / 文稿”是同一作品的两个视图，不是 AI 工作模式。手机不展示桌面的三栏缩小版。横屏仍保证完整单栏体验；平板双栏可后续适配。

### 4.2 主要流程

1. 首次使用可以先建作品和离线编辑；首次发送时引导配置模型。密钥为空不阻止浏览本地内容。
2. 新建作品仅填写名称和可选简介，自动创建背景、大纲、第一章，不要求选择系统目录。
3. 对话页显示当前 Session，点标题切换或新建；使用一个输入框自然讨论或发出写作请求。
4. 输入框上方显示当前参考文稿，可切换或清除。它只是路径提示，不暗示全文已发送给模型。
5. AI 成功修改后，消息内展示受影响文稿和“查看修改 / 回滚”。不增加每次写入前确认，不抢走正在输入的焦点。
6. 点“查看修改”进入对应文稿并定位修改处；返回对话恢复滚动位置和输入草稿。
7. 作者浏览旧消息时不强制滚到底部，显示“有新内容”；思考和工具轨迹默认折叠，沿实际时间顺序展开。
8. 文稿页支持目录、Markdown 阅读、纯文本编辑；背景、大纲、正文、资料用同一文件树呈现。

### 4.3 编辑与保存

- 编辑以单文档为单位，不将全书放进一个编辑器；首版用文本编辑控件，不要求富文本所见即所得。
- 输入草稿与正式文稿分开：输入停止约 500 ms 后保存草稿；完成中文 composition 后再处理自动保存，避免破坏候选词和光标。
- 点击“保存”才提交正式文稿和新版本；离开编辑页先尝试保存草稿，草稿失败时留在当前页并给出复制文本出口。
- 草稿带 `baseRevision`。AI 改了同一文档后，保留作者草稿，显示版本变化；不得把草稿自动覆盖到新正文。可比较后另存或重新编辑。
- 显示“保存中 / 草稿已保存 / 文稿已保存 / 保存失败”，只在数据库提交返回后显示已保存。系统强杀可能丢失最后一段尚未提交的输入，不能承诺零丢失。
- 恢复历史只恢复作品文稿，保留对话，恢复前保留当前版本；单次回滚遇到后续冲突时拒绝覆盖。

### 4.4 布局与可访问性

安全区、键盘高度与可视 viewport 共同决定输入框位置；禁止双重补偿造成大块空白。正文默认字号不小于 16 CSS px、可调；触控目标至少 44 CSS px，并在真机核验。支持系统字体缩放、读屏标签和足够对比度。

Android 返回顺序：关闭键盘/弹层 → 返回上一页 → 返回作品列表 → 系统离开应用。iOS 返回手势不能丢草稿。更新流式正文不重建输入框 DOM，不打断选区、中文输入或滚动锚点。

## 5. 共享架构与桌面迁移

```text
Desktop UI ─ IPC facade ─┐
                        ├─ Application service ─ Shared core
Mobile UI ─ local facade┘          │                 │
                       Repository / Transport / Vault / Lifecycle
                                  │
                     Electron adapters / Capacitor adapters
```

移动端 Agent 运行在前台 WebView 的应用服务层，不是常驻原生后台服务。此结构不代表手机要连接桌面，也不启动本机 HTTP 服务。

建议新增目录，均属于未来实现规划：

```text
src/shared/          # domain、agent、providers、tools、contracts
src/adapters/        # desktop / mobile 平台实现
src/mobile/          # 路由、页面、状态、样式、入口
mobile/              # Capacitor 配置与 ios / android 原生工程
test/contracts/     # 双存储与双平台共用的行为合同
```

先保留 `src/main/`、`src/preload/` 和桌面启动命令；通过 facade 渐进接入共享代码。现有 CommonJS 可用动态 import 加载提取后的 ESM 核心，启动完成后再开放 IPC；UI 构建与主进程模块迁移分开交付。

共享层禁止引用 `electron`、`node:*`、DOM 和 Capacitor。注入 UUID、时钟、调度器、prompt 文本；用跨平台异步让出机制替换 `setImmediate`。平台支持的 Abort API 差异封装在执行层，不依赖手机恰好具备 Node 的全部 API。

| 端口 | 关键契约 |
| --- | --- |
| Repository | 查询作品/Session/文稿、分页消息、草稿；原子提交变更与回执；revision 检查 |
| ModelTransport | `start(requestId, providerId, payload)`，有序 bytes/header/end/error 事件，`cancel(requestId)` |
| CredentialVault | 保存、删除、存在性检查；UI 只得 `hasKey`，不提供取回明文接口 |
| ApplicationEvents | 作品、Session、逻辑 run、执行 attempt、单调 seq；UI 可重取权威状态 |
| FileExchange | 系统选择、导入检查、快照导出、分享；取消选择返回明确取消结果 |
| Lifecycle | 活跃/非活跃、启动恢复；不依赖退出回调必定执行 |

存储合同应表达具体原子操作，例如 `commitToolResult(expectedRevision, mutation, receipt)`；不得设计成让任意 JavaScript 回调跨原生桥持有 SQL 事务。SQLite 适配器在一次桥接操作内完成校验与提交。桌面适配仍使用现有 journal 实现同一业务结果。

手机接口以摘要、分页和增量事件为主，禁止每个 token 触发 `getState()` 传回全书全文与历史。迁移期桌面可保留现有 `getState`，后续再优化。

## 6. 数据持久化

### 6.1 SQLite 是手机版唯一权威数据源

文稿以逻辑相对路径保存在数据库中。`背景/背景设定.md` 等是作品内地址，不要求对应手机可见文件。Markdown 文件仅用于导入、导出，避免数据库与文件双写事务。Preferences 不适合作为复杂业务数据库。[Preferences 官方说明](https://capacitorjs.com/docs/apis/preferences)

建议表结构：

| 表 | 主键与关键字段 |
| --- | --- |
| novels | id、title、description、revision、activeSessionId、deletedAt |
| sessions | id、novelId、title、createdAt |
| documents | id、novelId、path、canonicalPath、kind、content、revision |
| messages | id、novelId、sessionId、role、status、content、sequence、runId |
| runs | id（逻辑任务）、messageId、sessionId、protocol、status、attemptId、累计计数 |
| run_steps | runId + stepIndex、完整原生 assistantMessage、观察版本、resultsAppended |
| tool_receipts | runId + callId 唯一、结果、changeId、documentId |
| revisions | id、novelId、source、changes、snapshot、createdAt |
| drafts | ownerType + ownerId、content、baseRevision、updatedAt |
| providers | id、protocol、baseUrl、model、预算、thinkingEnabled、credentialRef |
| ui_state / schema_migrations | 阅读位置与选择；数据库迁移版本 |

启用外键与唯一约束；逻辑路径使用统一归一化规则检测大小写和 Unicode 冲突。SQLite 参数化查询，不把模型输入拼成 SQL。正文单文档长度沿用现有 200,000 JS 字符校验；文件字节上限与字符上限分别检查，不混为一谈。

历史初期沿用最近 80 个变更记录的保留策略；裁剪历史不能删除仍用于恢复或去重的 run 回执。回收站仅隐藏作品，不自动删除数据库资产。首版不提供自动清空回收站。

### 6.2 原子性与恢复

一次 AI 写入必须在同一个事务内完成：核对文档 revision / 内容 → 更新文稿和作品 revision → 保存历史 → 保存修改消息 → 写入工具回执。提交失败则全部回滚，工具成功事件只在提交成功后发出。

重复的 `(runId, callId)` 返回已有结果，不再次改文稿。同一个逻辑任务继续执行时保留 runId，分配新的 attemptId；旧网络回调不得影响新 attempt。完成一轮工具后的协议结果追加与 `resultsAppended` 标志同事务提交。

数据库插件需验证崩溃恢复、事务串行化、磁盘满、锁冲突和迁移失败。迁移前制作一致性备份，不能直接复制正在使用的 SQLite 主文件而漏掉 WAL。迁移失败保留原库，不创建空库假装恢复成功。

本方案不承诺正文额外全库加密；首版依靠应用沙箱和系统数据保护，密钥单独安全保存。系统备份是否包含数据库、恢复后密钥缺失的处理，在发行阶段明确配置并测试。

## 7. 网络、密钥与模型兼容

现有 `generate()` 基于 Fetch ReadableStream。不能因为 CapacitorHttp 能发送 HTTP，就认定它与 Node Fetch 的增量 SSE、取消和重定向语义一致。官方接口主要返回完整 `HttpResponse`，需要独立验证。[CapacitorHttp 文档](https://capacitorjs.com/docs/apis/http)

首版选用原生流式网络端口，避免自定义模型服务的 WebView CORS 限制。网络插件在原生端读取密钥并添加认证头，JavaScript 只传 providerId 与请求体；密钥由输入框首次提交给 vault 后清空，不进入普通状态或日志。原生端校验请求目的地与该配置绑定，不能由页面任意指定 URL 并复用密钥。

- 原生桥先注册监听再启动请求。事件携带 requestId、attemptId、seq，按序交付 bytes；统一 SSE 解析器处理跨块 UTF-8、换行和工具参数分片。
- 对桥接队列设置容量及确认机制，批量传递小块；超限明确终止，不无限堆积。请求体、响应体继承当前预算并设独立字节上限。
- headers、HTTP 错误、正常完成、提前断流、取消分别处理；缺少完整终止标记的工具参数永不执行。
- 原生网络任务可取消，停止后丢弃迟到事件；不能只停止 UI 动画。前台任务总时限包括读取流和执行工具。
- 禁止携认证信息跟随重定向；正常验证 TLS。生产默认只支持 HTTPS，开发 HTTP 例外只在调试包使用，不全局关闭平台网络安全策略。
- 手机 `localhost` 指手机自己，不指电脑；不把桌面已有 localhost 配置自动迁移为可用配置。
- 更换服务商 origin 或协议时重新配置密钥；vault 写入与 provider 更新若部分失败，要清理孤立记录或显示需重新配置，不能误报保存成功。

保持 OpenAI-compatible 与 Anthropic 两套原生协议以及 DeepSeek 思考回传。共享测试覆盖协议，真实服务另做验证；“OpenAI compatible”不等于所有供应商均通过验收。自定义服务不增加不必要的浏览器专用 header。

## 8. Agent 生命周期与恢复

```text
idle → preparing → requesting → executing_tools → requesting → completed
                     │                 │
                     └────→ interrupted / cancelled / failed
                                      │
                              用户点击继续 → 新 attempt
```

手机号端首版全应用最多一个活动生成任务，额外保留每作品一个任务约束。其他作品可阅读、编辑；发送时说明已有任务，不自动排队或偷偷取消。该限制仅用于移动端，桌面保留当前并发行为。

| 事件 | 行为 |
| --- | --- |
| 用户停止 | 取消网络，不启动下一个工具；已在提交的事务完成或回滚后才显示停止结果 |
| App 进入非活跃状态 | 尽力取消并落盘，停止调度新工具；提示“生成已暂停，已完成修改保留” |
| 来电、锁屏、系统直接杀进程 | 不依赖回调；下次启动将非终态 run 标成 interrupted，按数据库提交结果恢复 |
| 断网 / 超时 | 保留完整步骤、回执、已提交文稿和可用部分显示内容；不自动重发可能产生费用的模型请求 |
| 用户继续 | 检查协议、凭据和归属；跳过已有回执，补齐缺失工具结果；必要时重新请求未完成的模型轮次 |
| 协议更换 | 不把原生工具 transcript 直接跨协议继续；要求切回原协议，或新建对话 |

“继续”是从持久化步骤继续任务，不是续接断掉的 TCP/SSE。未完整返回的模型轮次重新请求可能产生额外费用或不同文本，不承诺远程推理恰好一次。仅对已提交本地工具调用保证去重。

部分流式文本/思考按节流间隔保存为显示用片段；它们不进入有效 assistant/tool transcript，也不触发工具。保存失败立即停止后续修改并显示异常。恢复后说明片段不完整。

每个 attempt 沿用 200 轮、200 工具、总 1 小时、单轮 15 分钟上限；逻辑 run 保留累计计数。继续需要用户显式操作，不通过自动重启 attempt 无限绕过预算。

Background Runner 也受系统调度和执行时长约束，不用于承诺连续后台 Agent。[官方限制说明](https://capacitorjs.com/docs/apis/background-runner) 若未来要求锁屏持续写作，需要新增远程执行、认证、状态同步和通知设计。

## 9. 工具合同与并发编辑

沿用 Write/Edit/Read/Search/List 名称、参数、结构化结果及错误语义。虚拟文档树实现 List，正文查询实现 Read，Search 保留行号、上下文与截断预算。路径必须属于当前作品，禁止绝对路径、`..`、保留元数据路径及归一化冲突。

提取当前 `service/store` 的观察版本语义：模型轮次开始的文档快照与工具读取结果用于冲突检查；不在迁移时偷偷改成“每次 Write 都必须先 Read”的新规则。提交时在事务内再次校验 revision 与原文；中途作者保存了文稿，陈旧 AI 修改必须失败并返回模型重新处理。

不同工具按顺序提交，各自保存版本。多工具任务失败时保留前面已成功的工具，不把整个任务描述成全有或全无事务。错误回执同样持久化；模型修正后必须使用新的调用 ID。

## 10. 导入、导出与桌面互通

首版提供两类出口：便于阅读的 Markdown 导出，以及包含文稿、Session、对话和版本的完整作品包。两者在界面上明确区分，Markdown 不声称能恢复完整工程。

完整作品包建议后缀 `.imagine.zip`，内容为 `manifest.json`、按逻辑路径存放的 Markdown、`.imagine/project.json`。manifest 含 formatVersion、导出时间、来源版本、文件清单与 SHA-256。project.json 的兼容序列化保留现有 `{ version: 1, book: ... }` 结构和内部引用；数据库分表记录需还原成桌面所需的嵌套 messages/history/agentRuns，不能直接导出 SQL 行。扩展字段与格式版本在 P1 固定。

- 桌面已有作品目录可压缩后导入：读取其中 `.imagine/project.json`，通过专用 legacy 导入器校验。只有 Markdown 的目录包作为新作品导入，不伪造历史。
- 手机导出桌面兼容包前拒绝活动任务；用数据库一致性读快照导出，避免正文与历史属于不同时间点。草稿单列扩展元数据，不冒充正式文稿。
- 包不含 API Key、系统加密密文、电脑绝对路径或设备凭据。清除 projectPath 等机器绑定字段。
- 首版导入默认作为独立副本：为作品、文档、Session、消息、版本和逻辑 run 分配新 ID，用映射表重写历史快照、变化记录、草稿和执行记录里的实体引用。文档逻辑路径及模型原生消息中的 tool call ID 保持不变，回执以新 runId 隔离。验证所有引用归属，重复导入不得碰撞或覆盖原作品。未来合并需要单独设计。
- 存在运行中标记时转成 interrupted。对当前格式且完整通过验证的执行记录保留继续能力；未知格式的轨迹仅供查看，不恢复执行。
- 解压前后检查路径穿越、符号链接、重复/大小写冲突路径、非法编码及校验和；初始预算为压缩包 100 MB、解压 200 MB、5,000 项，并逐项检查，不信任 ZIP 声明大小。超限无部分导入。
- 导入在临时区完成检查，最终单事务登记作品。取消或失败不改变原库。未来格式拒绝导入并说明版本，不尽力猜测。
- 手机生成的包在桌面解压为新目录后，通过现有“打开已有作品”导入；P5 必须真实往返验证，不能仅依据 JSON 字段相似声称兼容。

手动导入导出不等于同步。首版界面不提供会让用户误认为已同步的状态提示。

## 11. 安全与发行边界

应用资源随安装包打包，生产不配置远程 `server.url`。Markdown 禁用原始 HTML；外部链接经系统浏览器打开，不允许任意导航接管 WebView。限制 CSP 和原生桥入口，禁止模型内容调用插件。

不得在日志、异常、崩溃报告或导出中记录密钥、认证头和完整请求正文。默认无遥测；引入遥测需另做明确设计。删除 provider 时同步清理 vault；重装、备份恢复、系统密钥失效时显示重新输入入口。

发布依次经过本机开发构建、真机内测、签名候选包。正式发行前核对当时平台的签名、隐私声明、SDK 和商店要求；本方案不等于已经具备发行资格或通过审核。构建流程采用本地 Xcode / Gradle 或可复现 CI，不依赖付费托管服务。

## 12. 分阶段实施与完成标准

各阶段输出代码、验证记录与尚未通过项。阶段验收不通过时先解决该风险，不通过删减数据一致性合同宣告完成。

| 阶段 | 工作与产物 | 完成标准 |
| --- | --- | --- |
| P0 技术验证 | 双平台最小壳；键盘/长文、SQLite 事务、vault、原生 SSE；依赖和设备矩阵 | 两端真机完成流式、取消、杀进程恢复和中文编辑测试；确定插件与最低平台基线 |
| P1 提取共享核心 | 分离协议、工具规则、执行器、平台端口；固定数据和交换格式 | 桌面现有 check/test 通过；现有创建、生成、停止、继续、回滚、目录监听流程不退化 |
| P2 手机数据层 | SQLite、迁移、草稿、版本、回执、密钥 | 故障注入下无半提交、重复写入或静默覆盖；旧样本迁移可重复验证 |
| P3 手机工作台 | 作品、Session、对话、阅读、编辑、设置和回收站 | 离线闭环完成；键盘/返回/字体缩放不丢草稿或遮挡关键操作 |
| P4 真实 Agent | 网络插件接共享执行器、两协议、思考、停止和继续 | 模拟异常矩阵全部通过；用户配置的真实服务分别完成工具写入及回滚 |
| P5 作品互通 | 安全导入、Markdown、完整作品包、桌面往返 | 正文/Session/版本等语义一致；冲突不覆盖；包内无密钥和机器路径 |
| P6 发布候选 | 性能、可访问性、签名、升级与备份恢复 | 指定支持设备通过验收，保留安装包与测试记录；无未处理的数据丢失问题 |

P0 若普通文本编辑控件不满足体验，再比较更合适的 Web 编辑器或局部原生编辑器；不在未验证前扩展为全应用重写。SQLite 插件不满足原子性时可用窄原生数据库适配替换，业务契约不降级。

## 13. 验收矩阵

以下均为未来验收要求，当前没有任何一项被本提案标记为已通过。

| 编号 | 场景 | 必须观察到的结果 |
| --- | --- | --- |
| M01 | 创建、重命名、移入回收站、恢复、重启 | 数据与选择正确恢复；回收站不物理删除作品 |
| M02 | 两 Session 交替发送、切作品 | 上下文隔离、文稿共享关系正确，结果不串写 |
| M03 | 中文联想、选区替换、撤销、键盘伸缩与返回 | 不跳光标、不重复输入；已提交草稿可恢复 |
| M04 | 五个工具的有效与无效参数 | 与桌面合同一致；路径和作品隔离；Search/Read 行号及截断正确 |
| M05 | AI 与手动保存交错 | 陈旧写入失败；正文和草稿都可找回 |
| M06 | 数据库提交前后分别强杀、重复回调 | 文稿/版本/回执一致；已有回执不重复执行 |
| M07 | 流式 JSON/UTF-8 分片、缺结束标记、429、断网 | 正确显示错误；不完整调用永不执行；无无限自动重试 |
| M08 | 停止、锁屏、来电、切后台、重启后继续 | 原请求被取消或失效；已完成修改保留；旧 attempt 不再写入 |
| M09 | 思考开关、两种协议、恢复轨迹 | 原生消息顺序和必要签名保留；片段不冒充完整消息 |
| M10 | 磁盘满、密钥失效、schema 迁移失败 | 明确失败、保留原数据；不显示虚假的保存成功 |
| M11 | 回滚与版本恢复后再编辑 | 冲突拒绝；恢复前有备份；对话不被抹除 |
| M12 | 手机→桌面→手机完整包；恶意/损坏包 | 正常包语义一致；异常包零部分导入；无密钥泄漏 |
| M13 | 长文、长对话、系统字体放大、读屏 | 可阅读和操作，不整库反复渲染，不丢焦点 |
| M14 | 升级、系统备份恢复、断电式终止 | 数据迁移有回退；缺失凭据可重新配置；不覆盖损坏库 |

性能测试集至少包含 200 章、每章 5,000 汉字、2,000 条消息，以及独立 50,000 字长章。冷启动首屏可交互目标 ≤3 秒，已加载作品切页目标 ≤300 ms，草稿提交目标 P95 ≤500 ms；均为待验证目标，不是当前性能结论。对话分页、思考/轨迹按需加载，流式 UI 合并到每秒约 10–20 次更新；测量 UI 延迟、峰值内存和桥接队列增长。

P0/P6 记录真实设备型号、系统、WebView、构建版本和采样方式；至少一台 iPhone、一台中端 Android。模拟器结果单列。目标支持的最低系统没有设备或覆盖证据时，不声明已验证。

## 14. 需要后续确定的产品选择

1. 首先交付 iOS 还是 Android，现有可用真机及签名账号情况。
2. 首版是否接受手动作品包交换；若要求自动同步，需要新增同步协议、冲突和账户设计再估算。
3. 是否必须锁屏继续写作；若必须，调整为远程任务架构，不以 Background Runner 代替。
4. 发行面向个人自用、内部测试还是公开商店；不同渠道的构建和验收范围分别定义。

上述未决项不阻止讨论本设计；实施时按第 1 节假设推进，若用户改变范围则先更新本规格。

## 15. 外部资料

核对日期：2026-09-27。下列资料说明平台能力；本方案中的数据模型、状态机和验收标准是 Imagine 的设计决定。

- [Capacitor 架构与接入](https://capacitorjs.com/docs)
- [CapacitorHttp API](https://capacitorjs.com/docs/apis/http)
- [Background Runner 及系统约束](https://capacitorjs.com/docs/apis/background-runner)
- [Preferences 的适用范围](https://capacitorjs.com/docs/apis/preferences)
- [社区 SQLite 插件源码与说明](https://github.com/capacitor-community/sqlite)
