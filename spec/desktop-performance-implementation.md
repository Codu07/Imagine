# 桌面性能优化实施与验收

基线：2026-09-29，当前 0.6.16 源码；问题与旧版测量见 desktop-performance-diagnosis.md。

## 阶段

1. 持久化：SQLite 分离作品、会话、文档、消息、run、步骤、回执、transcript、版本快照和编辑分支；写时复制事务仅提交变化记录。旧 library.json 保留为迁移前备份；项目目录仍可独立携带完整作品记录。保留文件修改 journal 与同步耐久提交。
2. 读取与计算：会话选择使用独立 UI 偏好；后台扫描读取必要字段；上下文按会话版本缓存，草稿增量估算，IME composition 期间不发统计请求。
3. 界面：侧栏摘要和当前会话单独加载，执行详情与版本详情按需读取；合并刷新，缓存未变化的消息，折叠思考延迟渲染，流式更新限频。
4. 验证：迁移/提交失败/崩溃恢复/便携项目/会话删除/编辑重发/跨协议上下文的回归测试；Electron 真实数据副本对比，包含空闲输入、快速切换和流式事件压力测试。

## 完成标准

- 轻量操作不复制/序列化完整作品或资料库；无变化扫描与历史数据体量解耦。
- 输入统计结果保留完整上下文与输出预算语义；旧请求不能覆盖新会话，中文合成阶段不执行重统计。
- 真实数据副本目标：会话切换 P95 < 100 ms，新建 P95 < 150 ms，空闲输入 P95 < 16 ms，无周期性 > 50 ms 排队。
- 完整功能测试和共享代码的移动端构建通过。性能结果和原生输入法/真实模型验证边界分别记录。

## 进度

- [x] 分离持久化与增量事务
- [x] 会话选择、扫描与上下文缓存
- [x] 按需加载与渲染
- [x] 功能回归、性能对比和最终逐项复核


## 已实现的变更

- `src/main/state-database.cjs`：拆分作品、会话、文档、消息、run、步骤、回执、transcript、版本快照及分支记录；内容哈希去重。写时复制事务保留未变化引用，仅提交变化记录，SQLite 使用 `synchronous=FULL` 和原子事务。会话选择单独保存为 UI 偏好。
- `src/main/store.cjs`：自动迁移旧数据并保留迁移前 JSON；项目目录仍保存完整便携记录，升级为 `.imagine/project.sqlite`。`file-transaction.json` 保留文稿与数据库提交的崩溃恢复语义。旧 JSON 变为格式标记，旧版应用会拒绝使用过期数据。
- `src/main/project-watch.cjs`、`project-files.cjs`：通过 revision 判断变化，按文件大小、mtime、ctime、inode 缓存内容；原生通知失效缓存，保留定期扫描和断开后恢复；不可读取的已登记文件不会误删记录。
- `src/main/service.cjs`：仅提取当前会话有效历史，按会话内容版本和模型配置缓存请求前缀；草稿增量计数。两种协议、当前文件提示、自动输出预算、思考及工具上下文保持原有语义。
- `src/renderer/app.js`：输入停止 250 ms 后统计，中文 composition 期间暂停，单一在途统计与过期结果隔离；缩小状态 IPC；缓存侧栏、文档、Markdown 和消息 HTML，未变化消息保留 DOM；思考/版本/非当前文档按需加载；合并刷新，流式绘制每 50 ms 合并。快速切换保留各自草稿，旧请求不能覆盖最后一次选择，已展开记录随内容版本重新加载。

## 固定数据实测

日期：2026-09-29。优化前为实施前冻结的 0.6.16 源码，优化后为 0.6.17；Electron 44.4.5 / macOS arm64。两次使用同一个 56,785,431 bytes（54.15 MiB）的真实资料副本，SHA-256 均为 `d20dfaa459a8d71e5d6b04cab28a74f872605f8db32dc465d325e8e1f3736483`；两个报告的 `sourceStableDuringRun` 均为 true。副本移除凭据并重建在临时目录，不修改运行中的安装版或真实作品，不调用模型。

| 指标 | 0.6.16 | 0.6.17 |
| --- | ---: | ---: |
| 会话切换，20 次，中位数 / P95 | 865.5 / 983.2 ms | 24.6 / 32.6 ms |
| 新建并切入，10 次，中位数 / P95 | 1,429.2 / 2,128.9 ms | 20.2 / 31.9 ms |
| 原当前会话空闲输入，84 次，P95 / 最大 | 30 / 68 ms | 5 / 8 ms |
| 长会话空闲输入，84 次，P95 / 最大 | 44 / 66 ms | 6 / 8 ms |
| 长会话输入超过 16 / 50 ms 的次数 | 19 / 3 | 0 / 0 |
| 全部作品无变化扫描，中位数 | 64.4 ms | 1.2 ms |
| 当前长会话 UI 状态体积 | 56,786,049 bytes | 193,286 bytes |
| 已显示长会话重复渲染，中位数 | 14.9 ms | 0.3 ms |
| 三次未变化渲染的 Markdown 调用数 | 507 | 0 |
| 连续 50 次输入触发上下文统计次数 / 主进程总耗时 | 13 / 654.3 ms | 1 / 0.2 ms |

原始结果：[优化前](validation/desktop-performance-before.json)、[优化后](validation/desktop-performance-optimized.json)。先前 0.6.14 安装版诊断另见 [排查报告](desktop-performance-diagnosis.md)，其数据快照不同，未混入此表。

性能窗口为隐藏的独立 Electron 窗口，关闭后台节流；切换计时到 JS/DOM 更新完成。输入由独立 Worker 每 50 ms 排程，经 Electron `insertText` 注入，正常组启用 3 秒扫描；两组均收到全部输入。控制组关闭统计/扫描，优化后长会话 P95 同为 6 ms。结果不代表物理屏幕绘制或原生中文输入法端到端延迟；真实中文输入、真实模型长时间写作仍需使用中体验验证。

## 功能与恢复验证

- `npm run check`：语法检查。
- `npm test`：117 项测试，包含旧数据迁移、完整记录重启恢复、SQL 提交失败、文件 journal 崩溃恢复、便携项目与迁移、监听外部编辑、停止/继续、会话删除、编辑重发、自动命名及两协议请求历史。
- 新增性能回归断言：新会话最多改变少量记录；选择会话不触发整库持久化；空扫描不克隆作品；读取失败不移除文档；UI 不携带无关会话/工具正文/快照；按需详情保留；缓存统计精确匹配完整请求估算。
- `npm run test:desktop`：独立 Electron 界面检查全部通过，覆盖快速切换与草稿、消息 DOM 身份、展开记录版本更新、详情读取错误恢复、新建立即聚焦且不重复选择、composition 与过期统计、文档与版本详情、流式和刷新合并。280 个同批流式事件合并为 1 次 Markdown 渲染，最终文字完整。结果见 [UI 检查记录](validation/desktop-performance-ui-smoke.json)。
- `npm run mobile:build`：共享代码在移动端 Vite 构建通过；未将构建结果当作 Android/iOS 真机验收。

## 复现

```sh
npm run check
npm test
npm run test:desktop
npm run mobile:build
node_modules/.bin/electron scripts/diagnose-desktop-performance.cjs /path/to/library.sqlite /path/to/report.json
```

诊断也兼容迁移前的完整 `library.json`；迁移后的 JSON 只是标记，应选择 SQLite。报告仅输出结构计数、源码/样本摘要和耗时，不包含正文及凭据。


## 安装包交付

- `release-v0.6.17/Imagine-0.6.17-arm64.dmg`：macOS Apple Silicon，0.6.17，未签名/公证的本机构建。
- 包内 39 个源码/提示词文件与当前工作区逐字节哈希一致；包内版本为 0.6.17，包含 `immer` 10.1.1。
- 从包内 `app.asar` 加载主进程模块、预加载脚本和界面，再次执行完整 Electron 界面检查，全部通过：[打包后检查](validation/desktop-performance-packaged-smoke.json)。
- `hdiutil verify`：VALID。DMG SHA-256：`a251c568ac20388a6305d0f5b1e59072ccd71d85dd78d5ba766bb5b1f2a87664`。
- 本次未替换 `/Applications/Imagine.app` 或重启正在运行的旧版；安装并打开新版后自动迁移数据。实际原生中文输入法及真实模型长时间使用不在本次自动化验收范围。
