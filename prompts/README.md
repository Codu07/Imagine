# 写作提示词

桌面 Pi Agent 使用 `writing-agent-desktop.md` 定义角色、写作规则与工具使用方式，由 `src/main/agent/writing-resources.mjs` 加载。移动端继续使用 `writing-agent.md` 及原有六个工具。

写作模板中的 `{{WORK_METADATA}}` 在运行时替换为仅含作品名的 JSON。当前文件路径保存在每条用户消息的 `system_reminder`，不会自动附加正文或章节目录。

桌面端根据当前操作系统填充 `{{OS}}`、`{{SHELL}}` 和 `{{SHELL_TOOL}}`，并注册对应的 Pi 原生命令工具。Windows 使用 `powershell`，示例来自 `powershell-desktop.md`。macOS 和 Linux 使用 `bash`，示例来自 `bash-desktop.md`。示例追加到命令工具的 `description` 中。三个平台均提供 `read`、`edit` 和 `write`。

作品根目录可放置 UTF-8 文本文件 `style.md`。Pi 对话首次发送时读取完整内容并保存为会话快照；文件缺失或只有空白时不追加。后续消息、继续执行、编辑重发和重启均使用该快照，修改文件后新建对话使用新版。权威快照保存在 Pi JSONL 的 `imagine.style` 条目，SQLite 保存其缓存。草稿上下文估算不会提前固定快照。

风格指引计入上下文预算，不静默截断。文件沿用作品文本限制（UTF-8、最多 800 KB / 200,000 字符，不支持符号链接），无法读取时发送会报错。只读取当前作品根目录，不递归寻找同名文件，也不读取应用安装目录或其他作品的文件。

开发模式下每次创建桌面 Pi 执行会话时重新加载 `writing-agent-desktop.md`。继续已有 Pi 对话时，SDK 会更新下一次请求中的提示词和工具清单，保留历史记录。旧引擎对话已封存，只能查看，不再加载提示词或执行模型请求。

桌面发行包包含本目录的副本。修改仓库文件不会改变已经打包的应用，需要重新构建并打开新版。连接测试与自动会话命名使用各自的短提示词，不加载文章风格指引。
