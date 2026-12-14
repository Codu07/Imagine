# Android 对齐桌面 0.6.29

日期：2026-10-12。基线为当前工作区桌面 0.6.29 和 Android 0.6.17 / versionCode 3。工作区无 Git 元数据，修改前源码备份：`/tmp/imagine-android-pi-20261012/before.tgz`。

## 实现范围与边界

- Android 新会话由与桌面相同版本的 `@earendil-works/pi-agent-core@1.1.0` 驱动，删除移动旧循环。桌面仍使用 Pi Coding Agent SDK；该 SDK 的 Node 文件系统、子进程和 CLI 资源不可直接运行在 Capacitor WebView。移动端使用 Pi 公共 Agent 的顺序工具执行、事件、取消与结算接口，SQLite 适配会话树与六种作品工具，不冒充完整 Coding Agent SDK。
- 共用桌面写作提示词、协议历史转换、供应商用量归一化与输出预算。工具参数对齐 read/ls/find/grep/edit/write，移动端操作作品 SQLite 文稿；edit 多处替换基于同一原文匹配并原子提交。没有旧 observed revision 拒写；手动编辑和版本回滚继续检查冲突。
- Pi 消息树是执行历史，UI messages/runs 是投影。分支保留旧输入和回复；编辑重发不撤销正文。中断恢复补齐缺失工具结果，不重放未知调用。文稿、版本、工具回执在同一 CAS 事务提交。
- 旧会话只读归档；新会话统一 Pi。原生 schema v3 升级前保留 SQLite 备份，旧版本拒绝新数据。归档不影响作品编辑、版本恢复和导出。
- 作品包支持桌面 manifest v2 / project v3 / Pi JSONL；保留分支并校验引用。导入始终生成副本。对于尚不支持的会话条目必须明确拒绝，不能静默截断。
- 手机保留触屏侧栏布局，补齐活动记录的顺序显示、文稿预览入口、归档入口与上下文/累计消耗。保留消息缓存、懒加载、50 ms 流式合并和 composition 保护。

## 执行与验收

1. Pi 适配、会话树、归档迁移与工具原子性；验证多轮、取消、超时、存储失败、缺失结果修复、分支和风格快照。
2. 新旧作品包与 SDK JSONL 往返、两种 API 协议、用量与上下文缓存；验证失败响应不执行工具、签名和缓存用量。
3. 手机 UI 对齐及 320/390 宽度回归；验证长历史懒加载、输入节点与滚动保持。
4. 全量测试、语法检查、Web 构建、Android APK、签名和包内资源核对；递增 versionCode，保留旧 APK。

真实供应商、真机中文输入、锁屏/强杀、覆盖升级、长时间性能需连接 Android 设备后另行验证。Node SQLite、Electron WebView 模拟与 APK 构建分别报告，不能互相替代。

## 完成情况与代码复核

| 对齐项 | 实现 | 验证 |
| --- | --- | --- |
| Pi 驱动与写作规则 | `mobile-pi-runtime.mjs` 调用 Pi 公共 Agent；移动旧循环已删除，入口保留取消/命名调度；加载 `writing-agent.md` | 六工具多轮、错误结果、次数预算、失败响应不执行工具 |
| 模型协议与用量 | 桌面/移动共用 `pi-wire.mjs`、`pi-usage-common.mjs`；原生 HTTPS 持有密钥；部分计数独立 usage 条目 | OpenAI/Anthropic 请求、签名历史、缓存/失败计数、SDK 文本估算一致性 |
| 文稿与版本 | 手机工具对 SQLite 文稿执行读写；文稿/版本/回执在同一 CAS 事务 | 多处替换、重叠匹配、大小写冲突、越界路径、磁盘失败中止后续写入 |
| 权威会话与恢复 | `pi_entries` 独立存储 Pi 消息树，UI 为派生投影；只修复工具结果，不重放 | 缺失工具结果/未知调用、启动取消后续接原任务、手动重建投影 |
| 归档与编辑重发 | 原会话只读，新会话 Pi；新分支保留旧输入与原正文版本 | 后端拒绝旧会话发送/改名、分支独立、UI 隐藏重试/编辑入口 |
| 风格与当前文件 | `imagine.style` 为权威快照，当前文件位置随每条用户输入保存 | 修改 style.md 或删除展示快照后仍保留原风格 |
| 桌面作品包 | manifest v2/project v3、Pi JSONL 全部分支；导入重映射实体 ID | 手机写入/编辑分支 → 桌面 SDK 继续 → 手机继续；正文与历史保留 |
| 手机交互 | 分轮记录、折叠思考/参数/结果、工具文稿预览、累计用量、归档提示 | 390×844、320×720 UI 回归；预览保持 composer、草稿和滚动 |
| 性能 | Pi 动态加载；完成会话不做启动重建；输入统计缓存；命名先读会话摘要，按需读取少量消息 | 正常启动不读 Pi/工具历史，100 次输入更新只读小说元数据；280 流式事件合为 1 次 Markdown 渲染 |

`test/mobile-pi.test.cjs` 是新增主要回归；旧移动测试更新为 Pi 原始消息与新预算语义，桌面“移动必须拒绝新包”的旧断言改为支持完整包、拒绝缺失 Pi 文件。

## 验证证据

- 修改前：154 项 Node 测试全部通过。修改后：168 项全部通过，另有最终 Pi 重点回归记录。
- `npm run check`：语法及桌面随包资源校验通过。
- `npm run test:mobile:ui`：16 组通过。运行隔离 Electron 中的实际 Vite bundle，通过测试构建注入模拟模型；发布包不含测试入口。
- `npm run test:pi:desktop`：9 组通过，验证共用模型协议/用量抽取后桌面 SDK 和 UI 正常。
- `npm run mobile:apk`：Gradle 构建通过，APK 签名通过；包内 Web 文件逐字节匹配 `mobile/www`，包含按需加载的 Pi runtime 与许可证。
- APK 与 build 3 证书 SHA-256 相同，versionCode 从 3 升至 4；尚未真机覆盖安装。

证据目录：[validation/android-pi](validation/android-pi/)。包信息、SHA-256、随包资源和源码摘要见 [package-verification.json](validation/android-pi/package-verification.json)；性能读取边界见 [performance.json](validation/android-pi/performance.json)。性能数据来自主机上的 SQLite 夹具及序列化桥接流量，不能解读为 Android 延迟或帧率。

## 已知差异和待验收项

- Android 使用 Pi Agent Core + SQLite 适配，而非完整桌面 Coding Agent SDK。六种工具主要 schema 对齐；手机 edit 使用唯一精确匹配，未移植 Pi 原生 edit 的模糊匹配容错；grep 是有界简单正则，复杂表达式返回明确错误，可改用字面搜索。
- 手机仍使用触屏侧栏、弹窗文稿预览和 composer 中的编辑重发，未照搬桌面的多栏布局。
- 会话包仅支持目前桌面默认生成的文本消息、普通分支及 usage/model/thinking 等元数据。图片、压缩摘要、未知条目明确拒绝导入。双方都未启用自动压缩或自动网络重试。
- Android schema v3 升级与表/索引代码已编译进 APK；实际旧库迁移、系统 Keystore、中文输入法、后台/锁屏/强杀、低内存、真实服务商长对话尚待真机验收。当前 `adb devices -l` 无设备。
- iOS 同步维护了数据表与协议配置校验源码，未运行 Xcode 构建或 iOS 真机。

推荐真机顺序：在旧包导出测试作品 → 同签名覆盖安装 → 确认旧对话封存与文稿完整 → 新 Pi 对话讨论/写入/多处编辑 → 停止/锁屏/强杀恢复 → 回滚 → 桌面作品包往返。先用作品副本完成验收。
