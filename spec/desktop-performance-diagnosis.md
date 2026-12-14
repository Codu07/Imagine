# 桌面端卡顿排查

> 此文保留优化前的原始诊断。优化已在 0.6.17 完成，同数据对比与回归结果见 [实施与验收记录](desktop-performance-implementation.md)。

日期：2026-09-29。对象：已安装 Imagine 0.6.14 / Electron 44.4.5 / macOS arm64。

## 结论

会话切换、新建以及空闲输入的性能问题均有可复现的本地原因：轻量交互进入了全库复制、同步持久化和全量上下文估算路径。当前资料库约 49.97 MiB，正文只有约 100 KB，但交互开销受整部作品的执行记录和版本历史影响。

本次仅新增诊断脚本与报告，没有修改应用业务逻辑。运行中的安装版未重启，原始资料库和项目文件未由诊断脚本写入，也没有发送模型请求。

## 基线与方法

- 使用已安装的 `/Applications/Imagine.app/Contents/Resources/app.asar` 加载实际模块、预加载脚本和页面；没有启动正常入口的单实例锁。
- 排查开始时关键源码与安装包一致；期间工作区出现其他改动，因此最终结果固定使用安装包。报告 JSON 记录关键源码 SHA-256，并确认测量过程中未变更。
- 读取一次真实 `library.json`，在临时目录重建文档及元数据；所有项目路径替换为临时路径，清除 API 凭据。临时目录在结束后删除。
- 主进程同步操作预热一次，再测量 3–5 次。页面操作在隔离、隐藏的真实 Electron 窗口测量，关闭后台节流，开启与正式入口相同的辅助功能支持。
- 页面计时终点是 JavaScript / DOM 更新完成，不包含已验证的物理屏幕绘制时间。输入测试包括直接 DOM 事件和经 Electron `insertText` 的跨进程输入；后者由独立 Worker 每 50 ms 排程，避免主进程阻塞掩盖输入到达时间。
- 输入测试没有模型生成。正常组启用上下文统计与每 3 秒文件同步，对照组仅在隔离窗口取消这两项。每组 84 次输入，全部收到；这不是原生中文输入法端到端测试。
- 本机其他程序和原安装版继续运行；时间会受调度、GC、磁盘负载影响。多次试跑得到相同数量级，最终单次完整报告如下。

复现：

```sh
node_modules/.bin/electron scripts/diagnose-desktop-performance.cjs \
  "$HOME/Library/Application Support/Imagine/library.json" \
  spec/validation/desktop-performance-installed.json \
  /Applications/Imagine.app/Contents/Resources/app.asar
```

原始统计：[desktop-performance-installed.json](validation/desktop-performance-installed.json)。脚本：[diagnose-desktop-performance.cjs](../scripts/diagnose-desktop-performance.cjs)。报告只记录大小、数量、摘要及耗时，不包含正文、对话内容或密钥。

## 数据规模

主要作品包含 9 个会话、341 条消息、105 个 Agent run、80 条版本历史和 6 个文档。

| 内容 | 序列化大小 |
| --- | ---: |
| 全资料库 | 49.97 MiB |
| 主要作品文档 | 100,875 bytes |
| 消息 | 641,223 bytes |
| 版本历史 | 8,519,129 bytes |
| Agent 执行记录 | 42,863,593 bytes |
| 执行记录中的 transcript | 24,191,525 bytes |

每个 run 的 `transcript` 保存其输入历史；长期多轮会重复保存前序上下文。`steps`、`receipts` 又保留执行数据。版本历史则保存整套文档快照，最多 80 条。它们有恢复和重放用途，但当前全部放在高频交互使用的大对象里。

## 测量结果

以下为最终完整试跑的样本中位数；输入组单列 P95 和最大值。

| 操作 | 耗时 | 含义 |
| --- | ---: | --- |
| 两个已有长会话之间切换，直到 DOM 更新 | 763.1 ms | 6 次，范围 703–835 ms |
| 新建会话并切入，直到 DOM 更新 | 1,143.9 ms | 3 次，范围 1,104–1,153 ms |
| 主进程修改会话选择 | 603.1 ms | 不含 IPC 和界面更新 |
| 主进程再次选择相同会话 | 478.6 ms | 没有实际改变也会全量持久化 |
| 选择小作品的同一会话 | 462.0 ms | 会被另一个大作品的历史拖累 |
| 获取全部状态，经 IPC 返回页面 | 40.7 ms | 主进程 publicState 自身约 18 ms |
| 长会话一次上下文统计 | 42.9 ms | 主进程同步执行 |
| 同作品全新空会话一次上下文统计 | 17.9 ms | 空会话仍复制完整作品 |
| 全部作品文件同步，无变化 | 60.8 ms | 正式应用每 3 秒调用 |
| 已有长会话重复渲染 | 15.2 ms | 仅 JS/DOM，未计物理绘制 |

一次会话选择的分解：总计 615.8 ms，其中 `persist()` 353.2 ms，`saveProjectMetadata()` 245.6 ms。一次无变化的主要作品扫描总计 59.5 ms，其中三次 `getBook()` 深复制分别耗时 18.9、18.0、17.4 ms。

| 空闲输入测试 | 输入延迟 P95 | 输入延迟最大值 |
| --- | ---: | ---: |
| 原当前短会话，统计与扫描开启 | 26 ms | 44 ms |
| 长会话，统计与扫描开启 | 42 ms | 58 ms |
| 相同长会话，对照组取消统计与扫描 | 3 ms | 5 ms |

长会话正常组 84 次输入有 15 次超过 16 ms、4 次超过 50 ms；对照组没有超过 16 ms。正常组主进程排队最大 57 ms，与输入最大延迟 58 ms 接近，表明本次测试延迟主要发生在主进程排队阶段。

直接在 renderer 中派发 DOM input 的对照测试，50 次输入处理本身最高 0.5 ms、帧间隔最高 9.3 ms，但 2.5 秒内触发 13 次上下文计算，累计占用主进程 773.1 ms。这解释了为什么只测试 DOM input 会漏掉跨进程输入等待。

## 根因与调用链

### 1. 会话选择进入全库同步事务，优先修复

`renderer.switchSession()` 等待 `selectSession()` 后才更新当前会话和刷新页面。`DomainStore.selectSession()` 仅需修改一个 ID，却调用 `Store.transact()`：

1. 深复制整个资料库，包括所有作品、Agent 记录、历史和已移除作品。
2. 比较全部作品文档。
3. JSON 序列化整个资料库，同步写入、fsync、复制备份、重命名。
4. 遍历每个自定义项目，序列化整个作品，读取整个 `.imagine/project.json` 比较；变化时再次同步写入。

即使重复点击已选会话，仍然执行这些步骤。IPC handler 的 `async` 声明不改变内部同步工作会阻塞 Electron 主进程的事实。

证据：`src/shared/domain.cjs::selectSession`；`src/main/store.cjs::transact/persist/saveProjectMetadata`；`src/main/project-files.cjs::atomicWrite`；`src/renderer/app.js::switchSession`。

### 2. 新建会话重复提交一次完整事务

`createSession()` 已经写入 `activeSessionId`；页面随后调用 `switchSession()`，再次 `selectSession()`，重复全库提交，最后 `getState()` 和 `render()`。新建空会话需要约一秒，主要时间不来自命名请求。

证据：`src/shared/domain.cjs::createSession` 和 `src/renderer/app.js` 的 `[data-new-session]` 点击处理。

### 3. 输入统计每约 180 ms 同步处理完整作品

`input → updateContextUsage → IPC contextUsage → Service.contextUsage → getBook → contextFor → requestBody → contextUsage`。

- `getBook()` 使用 `structuredClone`，包含整部作品约 50 MiB 的全部历史；即使当前会话刚创建也一样。
- 对当前会话重新拼接历史，再遍历序列化请求逐字符估算 Token；没有历史统计缓存或草稿增量统计。
- 180 ms 定时器是持续输入时的限频，并不是等停止输入后才运行的防抖。没有中文 composition 隔离，也没有计算进行中的合并限制。
- 结果过期版本校验只能丢弃 UI 更新，无法取消已经完成的主进程重计算。
- 自动预算且模型被识别时，`requestBody()` 内部先统计一次，外层又统计一次。

空闲输入对照实验支持这些同步计算造成输入排队的判断；原生中文输入法候选框和上屏延迟仍需单独验收。

证据：`src/renderer/app.js::updateContextUsage`；`src/main/service.cjs::contextUsage`；`src/shared/domain.cjs::getBook`；`src/shared/providers.cjs::estimateTokens/requestBody`。

### 4. 空闲后台扫描也复制整部作品三次

`ProjectWatch` 每 3 秒对所有作品执行 `sync()`。读取扫描前 revision、`syncProject()` 内部取作品、读取扫描后 revision，均使用深复制整部作品的 `getBook()`。另外会同步遍历文件目录；已知文档在过滤存在性和读取内容时被读取两遍。

当前只有 6 个文档，主要浪费来自复制几十 MiB 的无关历史，而非正文体量。这也会发生在完全不生成、不修改文件的时候。

证据：`src/main/project-watch.cjs::sync/scan`；`src/main/store.cjs::syncProject`。

### 5. 界面刷新仍然全量计算，生成时会放大

`getState()` 把几乎整个库送到页面，包括所有会话、transcript、工具结果、历史文档快照及旧消息分支。`refresh()` 每次重新渲染侧栏、聊天和文档。

现有 `reconcileMessages()` 保留未变化 DOM 节点，但在比较之前已经重新执行了全部 Markdown、生成完整 HTML、解析到 template，再逐节点比较 outerHTML。折叠的思考内容也先完整渲染：样本长会话有 6,662 个消息区元素、69 个折叠活动区，三次刷新仍调用 507 次 Markdown。

流式 delta/reasoning 每个事件还会对累计全文执行 Markdown 和 innerHTML；所有事件都触发输入统计，step/tool/done/idle 通过 `refreshQueued()` 排队全量刷新，队列没有合并。上述生成路径为代码证据，本次没有把真实模型流式负载当作已测结果。

## 修复顺序与验收建议

1. **先拆开轻量交互和全库存储。** 会话选择使用独立的小型 UI 状态；同会话选择直接返回；新建后直接切入，避免第二次事务。不要通过取消文稿事务的 fsync 或备份换取速度。
2. **清除空闲输入和扫描的深复制。** 增加有边界的只读访问接口，仅取 revision、documents 或目标会话有效历史；不应简单把公共 `getBook()` 改为可写的共享引用。历史 Token 用量按会话及内容版本缓存，草稿只做增量估算；IME composition 完成后再刷新统计，限制在途请求并合并过期工作。
3. **缩小 IPC 和刷新范围。** 侧栏只传摘要，当前会话按需读取；版本快照、工具详情按需加载。合并 refresh 请求；按消息内容版本缓存 Markdown，折叠详情延迟渲染，流式更新按帧或固定频率合并。
4. **调整持久化结构。** 让会话、消息、run、步骤、版本快照分离，以增量写入替代单体 JSON 全量提交；可沿用项目已有 SQLite 方向。保留完整上下文、恢复记录及文件事务语义，迁移必须有一致性和恢复测试。

建议使用同一约 50 MiB 的脱敏样本验收：已有会话切换 P95 < 100 ms、新建 P95 < 150 ms；轻量交互不再进行全库同步序列化；空闲输入 P95 < 16 ms、无周期性 > 50 ms 排队；空闲扫描与作品历史体量解耦。以上是后续目标，尚不是已实现结果。

另外保留真实中文输入法、长时间多轮写作、生成同时输入、外部文件修改、崩溃恢复、编辑重发和会话隔离的验证。此次没有运行功能全套测试，因为未修改业务代码；诊断脚本通过语法检查并完整执行。
