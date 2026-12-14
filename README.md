# Imagine Desktop

Electron 小说创作桌面应用。三栏工作台：小说列表、AI 对话、背景/大纲/正文。讨论和写作使用同一个输入框；AI 和手动编辑直接保存到作品文件。

## 运行与打包

本地开发需要 Node.js 22 或更新版本和 npm。Windows 上的写作 Agent 使用 PowerShell，优先使用 PowerShell 7，也支持系统自带的 Windows PowerShell。Windows 和 Linux 运行检索测试前，请安装 ripgrep 并确认终端能执行 `rg --version`。

```sh
npm ci
npm start
```

```sh
npm run check
npm test
npm run pack  # release/mac-arm64/Imagine.app
npm run dist  # macOS arm64 zip
```

当前产物未进行 Developer ID 签名或 Apple 公证，面向本机开发体验，非正式对外发行。其他平台尚未打包验证。

## 桌面外观

桌面图标采用圆形黑底与简洁毛笔标志，应用图标、侧边栏、配置页和页面小图标使用同一图案。原始图片保存在 `assets/icon-source.png`；在 macOS 上执行 `npm run icons` 可重新生成 PNG、各尺寸 iconset、打包使用的 `assets/icon.icns` 和界面图片。

打开「配置 → 外观」可切换深色、浅色或跟随系统，并分别调整界面字号（12–18 px，默认 14）、对话字号（13–24 px，默认 15）和小说正文字号（14–28 px，默认 16）。输入框随对话字号调整，文稿编辑框随小说正文字号调整。

设置立即生效，提供实时预览和「恢复默认」。外观偏好保存在本机应用的 localStorage，重启后保留，不随作品导出。跟随系统会实时响应设备的深浅色切换。详见 [外观设置说明](spec/appearance.md)。

## 连接 DeepSeek

1. 在应用左下角打开“模型与 API 设置”。
2. 选择 DeepSeek 预设：地址 `https://api.deepseek.com`，协议 OpenAI 兼容，默认模型 `deepseek-flash`。
3. 填入自己的 API Key；模型也可改为 `deepseek-v4-pro` 或服务商提供的其他可用模型 ID。
4. 点击“保存并测试”，成功后开始讨论或写作。

模型名称按 2026-09-24 的 [DeepSeek 官方文档](https://api-docs.deepseek.com/) 配置。DeepSeek 请求显式使用 `thinking: {type: "disabled"}`，首版提供响应较快的非思考写作流程。应用不保存或展示模型内部思考过程。

也支持自定义 OpenAI-compatible Chat Completions 服务和 Anthropic Messages 服务。模型必须支持 function/tool calling 才能更新工作稿。HTTPS 用于远程 API；本机 localhost / 127.0.0.1 / ::1 可使用 HTTP。

“保存并测试”会发出一条简短测试请求。小说资料只在用户发送写作消息时发送给当前配置的服务商。更换 API 站点或协议时必须重新提供密钥，不复用旧服务商的密钥。

## 本地数据

- macOS 默认目录：`~/Library/Application Support/Imagine/`；通过设置中的“打开本地数据文件夹”可定位实际目录。
- `library.sqlite` 保存小说、文档、会话、消息、执行步骤及模型配置，按变化记录增量提交。
- API Key 在 Electron 主进程使用 `safeStorage` 加密后保存；不会返回 renderer 或进入 Markdown 导出。系统加密不可用时拒绝保存密钥。
- 数据使用 SQLite 原子事务和同步耐久提交；文件修改继续使用 fsync、原子替换和恢复日志。首次从旧版迁移会保留 `library.json.pre-sqlite.bak`，原 `library.json` 改为格式标记，旧版应用会拒绝打开以避免写入过期副本。迁移后备份请退出应用并复制整个数据目录；迁移前备份不会包含之后的新内容。系统加密密钥未必可跨机器解密。
- 若数据损坏，应用停止加载；请先保留完整数据目录，再从一致备份恢复。不要在应用运行时手动改数据。
- 桌面端不再生成文稿历史版本或提供回滚入口。旧版历史数据保留。重要修改前，可在作品菜单中选择“备份完整作品”。
- 开发联调可通过 `IMAGINE_DATA_DIR=/absolute/path npm start` 指定隔离数据目录；打包应用忽略该变量。

## 桌面 Agent（Pi SDK）

桌面对话使用 Pi Coding Agent SDK，加载 `prompts/writing-agent-desktop.md`。系统提示会标明当前操作系统和命令环境。Windows 提供 `powershell` 工具，使用 `Get-ChildItem -Name` 浏览目录。macOS 和 Linux 提供 `bash` 工具，使用 `ls -1` 浏览目录。三个平台都可以使用 `read` 读取文件、`edit` 局部替换文本、`write` 新建或覆盖文件。

命令工具在作品根目录启动本机 Shell，具有应用进程的访问能力。只查作品文件、只用命令做查询是对模型的提示，命令仍可能访问其他路径或修改文件。命令结束后，应用会按外部变更同步作品内的文稿。旧引擎对话继续只读封存，保留消息、思考和工具记录。

实现和验证见 [Pi 技术方案](plan/pi-coding-agent-sdk.md) 与 [实施报告](plan/pi-coding-agent-sdk-implementation.md)。Android 0.6.29 已接入同版本 Pi Agent Core，使用原生 SQLite 会话与工具适配；详见 [Android Pi 对齐记录](spec/android-pi-alignment.md)。共享传输和作品领域代码继续保留。

桌面的上下文占用使用 SDK `getContextUsage()`，草稿和流式新增文本使用 SDK `estimateTokens()`；发送前预算、连接测试和自动命名也采用 SDK 口径。界面悬停可查看 `getSessionStats()` 汇总的写作会话消耗及缓存输入，包含历史分支，不含命名和连接测试。供应商漏报用量时显示累计值不完整；压缩后的未知上下文不会显示为零。SDK 的本地估算不是精确分词，窗口上限仍来自模型设置中注册给 SDK 的值。

## Android Pi 写作 Agent

Android 新对话使用 Pi Agent Core 1.1.0，保留 read、ls、find、grep、edit、write 六个作品工具。旧对话只读封存。桌面 Coding Agent SDK 的 Node 文件系统与子进程不在 Android WebView 中运行，手机使用 SQLite 文稿、会话树和原子版本记录适配。

手机端继续使用 `prompts/writing-agent.md`，与桌面共用模型协议历史转换与用量规则。完整作品包支持 Pi 分支双向交换。手机端的工具写入、版本、回执原子提交，继续执行先修复未知结果而不重放旧工具。手机保留侧栏和触屏布局，增加分轮思考/工具记录、文稿预览、上下文及累计消耗。

单次模型响应仍限制为 20 MB（20,000,000 字节），包括流帧、正文、思考和工具参数。未完整接收的响应不执行工具，先前成功的修改保留。功能差异、限制和验证边界见 [手机版说明](mobile/README.md)。

## 项目文件与迁移

新建作品时选择保存位置，应用在其中创建同名文件夹。可用“打开已有作品”导入 Markdown 目录或含 `.imagine/project.json` 的作品。旧作品仍保留在数据目录 `projects/<novel-id>/`，通过“作品文件 → 迁移保存位置”迁移；迁移成功后原目录保留为备份。

```text
背景/背景设定.md
大纲/剧情大纲.md
正文/第一章-<id>.md
资料/人物.md              # 可以按需创建子目录
style.md                  # 可选，Session 启动时加载的文章风格指引
.imagine/project.json     # 项目格式标记
.imagine/project.sqlite   # 对话、Session 和执行记录，不含 API 配置
```

旧版小说自动迁移，不删除对话、历史或模型配置；旧版项目记录保留为 `.imagine/project.json.v1.bak`，新格式的作品目录需使用本版或更高版本打开。旧文件名一旦生成便保持稳定；标题编辑不会自动重命名路径。

桌面端的 `edit` 和 `write` 共用最终文本校验与原子写入。写入后从磁盘同步文稿和预览。若在保存工具结果前中断，重启时会同步当前文件，并将缺失的工具结果标为未知，不会自动重放写入。

手动编辑保存时检查文件是否已被修改，并使用 `file-transaction.json` 协调 SQLite 与作品文件的提交和恢复。目录监听和定期扫描会同步外部 Markdown / TXT 文件的新增、修改、重命名和删除。目录不可用时保留本机记录并提示异常。

自选目录的作品备份时复制整个作品目录（包含隐藏的 `.imagine/`）。`library.sqlite` 保留本机记录与恢复副本，API 配置只保存在应用数据目录。副本写入失败时显示同步异常，本机已提交记录保留；不支持同时运行两个 Imagine 实例编辑同一作品。旧作品仍需备份整个应用数据目录。移除作品只移入列表回收站，不删除磁盘文件。

## 验证与文档

- 桌面性能优化及同数据验收见 [实施记录](spec/desktop-performance-implementation.md)。`npm run test:desktop` 在临时目录和独立 Electron 窗口验证快速切换、草稿、按需详情、输入合成及流式刷新；不调用模型。

- 桌面四个工具、文件工具路径检查、旧数据迁移、崩溃恢复、两协议原生工具结果、多轮修正、取消和继续执行具有自动化覆盖。
- 真实 DeepSeek 商业 API 仍需用户自己的 Key，本地模拟协议测试不等价于商业服务实测。
- `prototype/` 保留早期浏览器原型，数据独立。
- [Agent v0.2 设计与验收](docs/agent-v2-plan.md)
- [产品设计](docs/product-design.md)
- [桌面初版计划](docs/desktop-v1-plan.md)
- [DeepSeek Tool Calls](https://api-docs.deepseek.com/guides/tool_calls/)
- [Anthropic 工具定义](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools)
- [Electron 安全建议](https://www.electronjs.org/docs/latest/tutorial/security)

## 多对话 Session（v0.4）

左侧使用紧凑的作品与对话层级列表。作品行右侧「＋」新建对话，点击对话切换，行尾「⋯」展开重命名和删除菜单；箭头可折叠作品。删除需要确认，会清理该对话及其聊天、执行记录，保留作品文件；最后一段删除后自动创建空白「新会话」。正在生成的对话需停止后才能删除。每个 Session 独立保存聊天与执行记录，共享作品文件；旧聊天自动归入「创作讨论」。切换时保留当前运行期间的输入草稿和阅读位置。为避免写入冲突，同一作品一次执行一个生成任务。

详见 [Session 数据与行为说明](docs/sessions.md)。

## 思考模式（v0.6）

配置 → 模型与 API 中的“思考模式”开关按模型配置保存，目前适配 DeepSeek 官方 OpenAI 兼容接口。旧配置保持关闭；保存后对下一次生成生效，不改变正在执行的请求。其他服务不会收到不支持的 DeepSeek 参数。

模型实际返回的思考内容独立于最终回答，按轮次保存在执行记录中；对话中默认收起，可展开查看，流式更新保持用户的展开状态。工具使用记录采用相同的折叠交互。对话按照实际发生顺序显示；连续的思考与工具调用归入紧凑的一行执行状态入口，默认折叠，展开后保持事件原序；中间的模型对话正文仍在原位置显示。不显示轮次标题或独立思考卡片。关闭模式不删除历史思考记录。取消或请求失败时已收到的部分思考可查看，但不会作为完整响应继续执行工具；进程被强制终止时未完成的流式片段不保证保留。

DeepSeek 工具调用按官方协议回传 reasoning_content，最终回答的思考内容也保留在后续聊天上下文中。此内容不会被拼入 System Prompt 或小说文件。

## 手机版（Capacitor）

Android 0.6.29 / build 4 构建入口：`npm run mobile:apk`，构建产物位于 `release-mobile/`。浏览器交互预览：`npm run mobile:dev`。

本轮功能和性能对齐结果见 [Android Pi 对齐与验收记录](spec/android-pi-alignment.md)。详见 [手机版构建与使用](mobile/README.md)、[手机版设计](spec/mobile-capacitor.md) 和 [实施与验收记录](spec/mobile-implementation.md)。手机使用独立本地存储，通过作品包与桌面交换；不自动同步。Android 真机和真实模型验收尚待完成，iOS 工程尚未完成 Xcode 构建验证。

## MiniMax M Plan（桌面端）

1. 在「配置 → 模型与 API → 添加模型」中选择「MiniMax」。默认使用 Anthropic 协议和国内站 `https://api.minimax.cn/anthropic/v1`。海外站请改为 `https://api.minimax.io/anthropic/v1`。Imagine 会自动追加 `/messages`，请保留地址中的 `/v1`。
2. 从[套餐管理](https://platform.minimax.cn/console/plan)复制 M Plan 订阅 Key，填入 API Key。普通 API Key 会按量计费。更换站点后需重新填写密钥。
3. 选择 `MiniMax-M4`（默认）或 `MiniMax-M3.1-Flash`，点击「保存并测试」。也可点击「获取模型列表」查看接口返回的型号。

两款模型的思考模式始终开启。Imagine 默认使用「中」档，写作时可在五档之间切换。连接测试和自动命名使用「低」档，保留写作时的选择。自动配置的上下文窗口为 1,000,000 Token，单次输出预算为 131,072 Token，包含思考消耗。详见[模型参数说明](spec/model-limits.md)和 [M Plan 接入指南](https://platform.minimax.cn/docs/m-plan/quickstart)。

## Kimi 与 GLM

桌面端在「模型与 API → 添加模型」中提供 Kimi、GLM 快速填写：

- Kimi 默认使用 `https://api.moonshot.cn/v1`、`kimi-k2.6`，上下文预算 262,144 Token。
- GLM 默认使用 `https://open.bigmodel.cn/api/paas/v4`、`glm-5.3`，上下文预算保守设为 1,000,000 Token。
- 填写相应平台 API Key 后可「保存并测试」。地址和模型 ID 可编辑；切换型号后应按该型号调整上下文预算。
- Kimi K2.5/K2.6 和 GLM 4.5–4.7、5/5.1/5.2 提供思考开关；Kimi K2 Thinking、K2.7 Code、K3 及 GLM 5.3 为始终思考，界面禁用关闭开关。未知型号不发送未经确认的思考参数。
- 支持流式思考、工具调用和历史 `reasoning_content` 回传。GLM 4.7/5 系列开启思考时使用 `clear_thinking: false` 保留思考。工具结果和用户消息的 `system_reminder` 继续保留。
- 不配置固定采样参数，使用服务商默认值。Kimi K3 不发送 K2.x 的 `thinking` 参数。

协议依据：[Kimi 模型参数](https://platform.kimi.com/docs/api/models-overview)、[GLM 思考模式](https://docs.bigmodel.cn/cn/guide/capabilities/thinking-mode)、[GLM 5.3](https://docs.bigmodel.cn/cn/guide/models/text/glm-5.3)。验证覆盖本地模拟 API 和桌面配置界面；真实账号的访问权限、额度和服务端行为需要使用对应 Key 验证。

## 模型 Token 参数自动匹配

模型配置默认根据已收录的官方 API 地址和具体模型 ID 自动填写上下文与最大输出预算，切换型号时同步更新。取消「按模型自动匹配 Token 参数」可手动设置；未知型号和自定义服务仍使用手动配置。已有配置可打开编辑并保存以启用自动匹配。

自动模式会根据完整输入的估算用量收紧本次输出预算，不截断历史。参数是随版本发布的官方文档快照，覆盖范围、保守值及资料来源见 [模型参数说明](spec/model-limits.md)。

## 获取服务商模型列表

添加或编辑模型时，下拉框默认只显示当前服务商的预置型号。填写 API 地址和 Key 后，点击「获取模型列表」可从该地址查询最新 ID，无需先保存配置；查询本身不调用生成接口。编辑已有配置时，同一地址和协议可复用已保存的密钥。

成功后选项替换为 API 返回列表；获取失败时保留原有选项，始终允许手动输入。切换服务商、地址、协议或 Key 会清除旧列表。接口列出的型号不代表所有 Agent 功能均已适配；Token 预算和思考参数仍按已有配置处理，未知型号可手动填写预算。详细协议与验证见 [模型列表说明](spec/model-discovery.md)。
