# 模型 Token 参数自动匹配

桌面端收录了 DeepSeek、Kimi、GLM、OpenAI、Anthropic（2026-09-28 核对）和 MiniMax（2026-12-14 核对）的部分型号。账号可用范围以服务商实际返回为准。

## 行为

- 新建配置、编辑没有模式字段的旧配置，默认对已识别的官方地址和具体模型启用自动匹配；保存后生效。旧配置在重新保存前保留原有预算。
- 自动匹配时数值只读，切换型号更新数值；可取消勾选后使用较小预算。未知型号、自定义服务或未验证端点保留手动配置，不按型号前缀猜测上限。
- 服务端保存时重新解析模型表，不信任界面提交的旧数值。模式与数值一起持久化。
- 自动模式请求最大输出为 min(配置输出预算, 上下文窗口 - 估算输入 - 32 Token 余量)，最低申请 256；输入加输出超出窗口时拒绝发送。桌面通过 Pi SDK `getContextUsage()` 获取有效分支占用，并用 `estimateTokens()` 计入草稿和流式增量；传输层直接使用该预算，不再调用旧字符估算。移动端继续使用原有完整请求与 framing 估算。不会删除或截断历史；估算不能代替服务端精确计数。
- 手动模式保留原来的输入加预留输出检查。连接测试仅申请 256/4096 输出 Token，自动命名继续使用独立的小预算。
- GPT-5 系列与 Kimi K3 官方 Chat Completions 请求使用 max_completion_tokens；其他已支持协议保留其原生字段。仅有 Responses API 的 Pro 模型不列入预设。
- 官方仅给 K/M 缩写、未在所核对页面提供整数时，GLM/Claude 采用十进制保守预算，不声称是其精确二进制硬上限。DeepSeek 和 Kimi K3 使用官方给出的整数；Kimi 256K 窗口按 262144 配置。
- Kimi K2.6/K2.7 文档未清晰列出输出硬上限，采用 K2.6 官方示例的 32768 输出预算；界面明确注明保守值，允许手动调整。这不是已验证的最大输出能力。
- MiniMax 自动模式使用官方推荐的 131072 Token 输出预算。手动模式下，M4 最多 262144 Token，M3.1 Flash 最多 524288 Token。两者均通过 Anthropic Messages 的 `output_config.effort` 调节思考强度，可选 `low`、`medium`、`high`、`xhigh` 和 `max`。写作默认 `medium`，连接测试和自动命名使用 `low` 和 4096 Token。详见 [MiniMax Anthropic 兼容说明](https://platform.minimax.cn/docs/api-reference/text-anthropic-api)。
- 内置表随版本更新，不会在打开设置时联网发送 Key。

## 数据来源与当前配置

| 服务商 | 模型 | 上下文预算 | 输出预算 | 官方来源 |
|---|---|---:|---:|---|
| MiniMax | MiniMax-M4 | 1000000 | 131072 | [文档](https://platform.minimax.cn/docs/api-reference/text-chat-anthropic) |
| MiniMax | MiniMax-M3.1-Flash | 1000000 | 131072 | [文档](https://platform.minimax.cn/docs/api-reference/text-chat-anthropic) |
| DeepSeek | deepseek-flash | 1048576 | 393216 | [文档](https://api-docs.deepseek.com/zh-cn/api/list-models/) |
| DeepSeek | deepseek-v4-pro | 1048576 | 393216 | [文档](https://api-docs.deepseek.com/zh-cn/api/list-models/) |
| Kimi | kimi-k3 | 1048576 | 1048576 | [文档](https://platform.kimi.com/docs/guide/kimi-k3-quickstart) |
| Kimi | kimi-k2.6 | 262144 | 32768 | [文档](https://platform.kimi.com/docs/guide/kimi-k2-6-quickstart) |
| Kimi | kimi-k2.7-code | 262144 | 32768 | [文档](https://platform.kimi.com/docs/guide/kimi-k2-6-quickstart) |
| Kimi | kimi-k2.7-code-highspeed | 262144 | 32768 | [文档](https://platform.kimi.com/docs/guide/kimi-k2-6-quickstart) |
| GLM | glm-5.3 | 1000000 | 128000 | [文档](https://docs.bigmodel.cn/cn/guide/start/model-overview) |
| GLM | glm-5.3-flash | 1000000 | 128000 | [文档](https://docs.bigmodel.cn/cn/guide/start/model-overview) |
| GLM | glm-5.3-flashx | 1000000 | 128000 | [文档](https://docs.bigmodel.cn/cn/guide/start/model-overview) |
| GLM | glm-5.2 | 1000000 | 128000 | [文档](https://docs.bigmodel.cn/cn/guide/start/model-overview) |
| GLM | glm-5.1 | 200000 | 128000 | [文档](https://docs.bigmodel.cn/cn/guide/start/model-overview) |
| GLM | glm-5 | 200000 | 128000 | [文档](https://docs.bigmodel.cn/cn/guide/start/model-overview) |
| GLM | glm-5-turbo | 200000 | 128000 | [文档](https://docs.bigmodel.cn/cn/guide/start/model-overview) |
| GLM | glm-4.7 | 200000 | 128000 | [文档](https://docs.bigmodel.cn/cn/guide/start/model-overview) |
| GLM | glm-4.7-flash | 200000 | 128000 | [文档](https://docs.bigmodel.cn/cn/guide/start/model-overview) |
| GLM | glm-4.7-flashx | 200000 | 128000 | [文档](https://docs.bigmodel.cn/cn/guide/start/model-overview) |
| GLM | glm-4.6 | 200000 | 128000 | [文档](https://docs.bigmodel.cn/cn/guide/start/model-overview) |
| GLM | glm-4.5-air | 128000 | 96000 | [文档](https://docs.bigmodel.cn/cn/guide/start/model-overview) |
| GLM | glm-4.5-airx | 128000 | 96000 | [文档](https://docs.bigmodel.cn/cn/guide/start/model-overview) |
| GLM | glm-4.5-flash | 128000 | 96000 | [文档](https://docs.bigmodel.cn/cn/guide/start/model-overview) |
| OpenAI | gpt-5.5 | 1050000 | 128000 | [文档](https://developers.openai.com/api/docs/models/gpt-5.5) |
| OpenAI | gpt-5.4 | 1050000 | 128000 | [文档](https://developers.openai.com/api/docs/models/gpt-5.4) |
| OpenAI | gpt-5.4-mini | 400000 | 128000 | [文档](https://developers.openai.com/api/docs/models/gpt-5.4-mini) |
| OpenAI | gpt-5.4-nano | 400000 | 128000 | [文档](https://developers.openai.com/api/docs/models/gpt-5.4-nano) |
| OpenAI | gpt-4.1 | 1047576 | 32768 | [文档](https://developers.openai.com/api/docs/models/gpt-4.1) |
| OpenAI | gpt-4o | 128000 | 16384 | [文档](https://developers.openai.com/api/docs/models/gpt-4o) |
| Anthropic | claude-fable-5-1 | 1000000 | 128000 | [文档](https://platform.claude.com/docs/en/models/overview) |
| Anthropic | claude-opus-5-5 | 1000000 | 128000 | [文档](https://platform.claude.com/docs/en/models/overview) |
| Anthropic | claude-sonnet-5 | 1000000 | 128000 | [文档](https://platform.claude.com/docs/en/models/overview) |
| Anthropic | claude-haiku-4-5 | 200000 | 64000 | [文档](https://platform.claude.com/docs/en/models/overview) |
| Anthropic | claude-haiku-4-5-20251001 | 200000 | 64000 | [文档](https://platform.claude.com/docs/en/models/overview) |
| Anthropic | claude-sonnet-4-6 | 1000000 | 128000 | [文档](https://platform.claude.com/docs/en/models/sonnet-4-6/overview) |

## 验证

覆盖目录全部条目、官方端点与型号精确匹配、未知型号、手动预算、保存重载、型号切换、K3 输出接近上下文窗口时的预算收紧、完整历史保留与超限拒绝、OpenAI 输出参数字段。桌面 Electron 检查覆盖型号切换、自动/手动切换、只读字段和未知型号清空。未进行各模型最大长度真实生成，也未宣称模型服务端接受所有极限请求。

## 2026-09-29 K3 参数与生成失败诊断

- 依据 [Kimi Chat Completions API](https://platform.kimi.com/docs/api/chat)，K3 的 `max_tokens` 已弃用，改用 `max_completion_tokens`；继续按剩余上下文收紧预算，不改变历史消息。
- 官方 K3 端点（含中国站、国际站）显式传 `reasoning_effort`，允许 `low` / `high` / `max`。旧配置默认 `max`；桌面模型设置可调节。未知型号或代理服务不注入 K3 专用参数。
- K3 请求 `stream_options.include_usage=true`；解析 JSON 和 SSE 中的服务端用量，包括没有 choices 的最终用量事件。Anthropic 累计用量按 message_start / message_delta 合并。
- 长度截断、内容过滤、模型拒绝、连接提前结束分别显示原因及适用建议。错误文本记录原始结束原因、实际发送的输出上限和已收到的服务端 Token 用量；缺失用量明确标注，不用本地估算冒充。错误文本随原有失败记录保存。
- 异常响应中的全部工具均不执行；前面轮次已完成的工具记录和修改仍保留。历史失败记录没有原始原因，不能反推或补造。

验证结果：`npm test` 111 项通过，`npm run check` 通过。覆盖两种协议的 JSON/SSE 长度错误、过滤/拒绝、缺失用量、用量独立事件、拒绝标记，以及异常工具未写入、此前修改保留和错误保存后重载。隔离 Electron 窗口验证桌面强度选项默认值、真实 IPC 保存与重开、型号/端点切换隐藏选项；未调用真实 K3 API，未验证服务端极限输出或原失败任务重试。
