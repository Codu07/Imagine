# Imagine Pi Agent 方案入口

完整技术方案已统一整理到 [Imagine 基于 Pi Coding Agent SDK 的写作 Agent 技术方案](../plan/pi-coding-agent-sdk.md)。

以该方案为准：采用 Coding Agent SDK 管理执行和会话，复用 Pi 原生工具，使用写作提示词与扩展，通过工具 Hook 维护作品版本和数据库同步。不再以单独接入 pi-agent-core 或完整保留旧工具为主方案，也不要求保留基于旧 revision 的手动编辑覆盖保护。

SDK 接入与旧会话只读归档已经实现，具体边界和验证结果见 [实施报告](../plan/pi-coding-agent-sdk-implementation.md)。桌面新对话统一使用 Pi，旧执行链路已删除。
