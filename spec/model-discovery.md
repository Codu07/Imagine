# 桌面配置：服务商模型列表

## 问题与行为

原先 `provider-config.js` 将所有服务商的静态模型 ID 合并为一个数组，配置页直接使用全量列表。现在预置列表按精确的服务地址和协议筛选；自定义地址没有预置列表，支持手动输入。下拉组件在展开时重新读取选项，避免沿用第一次创建时的列表。

「获取模型列表」使用表单当前 API 地址、协议与 Key，调用列表接口，不要求先选模型或保存配置，也不发起生成请求。成功时以 API 返回的 ID 替换选项，保留当前输入；失败时保留现有选项并显示原因。返回空列表时允许手动输入。

切换服务商、修改地址／协议／密钥时恢复相应预置选项，并使旧请求失效；关闭或重新打开编辑框后，旧结果也不会覆盖新表单。获取到的列表只用于当次配置，不写入作品或应用配置。

## 请求与密钥

主进程执行 `GET <base>/models`，沿用已有 URL 校验：HTTPS 或本机 HTTP，拒绝 URL 账号、查询参数、片段和重定向。OpenAI 兼容协议使用 Bearer，Anthropic 使用 x-api-key 与版本头，并支持 after_id 分页。只在地址和协议均相同时复用已加密保存的 Key；切换地址或协议后需重新输入。网络超时 15 秒、单页最大 2 MiB、最多 10 页和 10,000 个 ID；不将服务端错误正文回显到 UI。

模型 ID 的发现与 Token／思考参数配置分开。服务端列出的 ID 不自动证明当前 Agent 对它的能力或接口有完整支持；未收录的 Token 参数继续由用户填写。

## 官方依据（2026-09-29）

- [DeepSeek GET /models](https://api-docs.deepseek.com/api/list-models/)。
- [Kimi 排障文档](https://www.kimi.ai/help/kimi-api/api-troubleshooting) 建议使用同一 Key 调用 GET /v1/models 确认型号。
- [OpenAI Models API](https://developers.openai.com/api/reference/resources/models/methods/list)。
- [Anthropic Models API](https://platform.claude.com/docs/en/api/models/list)，含分页字段。
- GLM 与自定义兼容站点按相同列表路径尝试；本次未找到 GLM 列表接口的明确官方文档，不声明所有服务商均支持。失败时使用预置列表或手动输入。

## 验收范围

单元与本地 HTTP 模拟覆盖服务商隔离、接口地址、协议鉴权、分页、错误、超时、响应边界、重定向及已保存 Key 的范围。桌面实测覆盖切换服务商、获取后更新下拉选项、手动输入、失败回退和异步结果过期。不使用用户的真实 API Key；真实账号权限与服务端行为需用户安装测试。

## 验证结果（2026-09-29）

- `npm run check` 通过，`npm test` 91 项全部通过，其中新增 7 项模型列表测试。
- 独立测试数据目录下 Electron 实测通过：五家预置模型隔离、缺失 Key 提示、本地 HTTP → IPC → 下拉选项更新、401 回退、切换服务商或密钥时的过期响应、手动 ID 与预算、920 px 窗口。未保存配置或调用生成接口，无 renderer/CSP 错误。
- [运行摘要](validation/model-discovery/smoke.json)、[Kimi 过滤截图](validation/model-discovery/kimi-filtered.png)、[API 获取截图](validation/model-discovery/api-models.png)。
- 已生成 `release-v0.6.12/Imagine-0.6.12-arm64.dmg`。37 个源码／提示词文件逐一匹配，DMG 完整性及挂载后版本／归档一致性通过。SHA-256：`4a5edc952dc8079ad39a3dbc9d2a9655093c3c53b692259e03bd3a3aaa1d92c8`。未进行 Developer ID 签名或公证。
