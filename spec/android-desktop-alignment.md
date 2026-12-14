# Android 与桌面 0.6.17 对齐

基线：2026-10-02。桌面 package.json 为 0.6.17；旧 Android 为 0.1.0 / versionCode 1。当前目录没有 Git 元数据，修改前源码备份在 `/tmp/imagine-android-alignment/before.tgz`。

本文保留 versionCode 2 的历史验收结果，其 APK 已另存为 `release-mobile/Imagine-0.6.17-build2-debug.apk`。常用路径 `Imagine-0.6.17-debug.apk` 已更新为 versionCode 3；最新侧栏版本见 [Android 工作台侧栏](android-navigation-drawer.md)。

## 差异与实施顺序

1. 数据与性能：移动端事务读取全作品、重复深拷贝并比较全部 JSON；改为按操作/会话读取、写时复制、按变化实体提交。执行 transcript 与编辑分支拆表。Android 查询直接使用会话索引和轻量投影，保留 CAS 原子性及升级备份。
2. Agent：复用桌面模型能力/预算/模型列表逻辑；补上异步自动命名、编辑重发、上下文统计与缓存。保留完整有效历史、工具幂等和中断继续。
3. 界面：补齐会话删除、即时新建、风格文档、模型设置、三种主题及独立字号；合并刷新、消息 DOM/Markdown 缓存、按需详情、过期异步响应隔离、中文合成期间暂停统计。
4. 交付：功能回归、浏览器/Electron 手机宽度 UI 测试、Android 编译和签名核对、新 APK 与验收记录。

## 范围与完成标准

- 对齐写作能力；保留 Android 的 SQLite 工作区、原生密钥存储、系统文件选择/分享与切后台中断行为。桌面本地目录监听、Electron 窗口操作不移植到手机。
- 普通会话操作不读取执行正文/历史快照；普通事务不序列化未变化记录；会话数据按需加载，统计缓存命中不读取整部作品。
- 请求参数、提示词、风格快照、有效历史、工具回执、版本恢复语义与桌面一致；测试覆盖失败、重试、编辑分支与过期命名。
- APK 构建、自动化检查、真机与真实模型验收分别记录。初始 ADB 设备列表为空；不将本机计时当成 Android 真机性能。

## 实施结果

| 桌面能力 / 原差距 | Android 实现与证据 |
| --- | --- |
| G01 上下文用量 | `MobileAgent.contextUsage` 缓存请求前缀；输入停止 250 ms 后计算，composition 时暂停，过期结果不覆盖当前会话；两协议估算与完整请求一致 |
| G02 编辑重发 | 最近用户消息接入 `editMessageId`；旧消息及执行分支独立存储，后续模型请求不携带旧分支；已写文稿不变 |
| G03 会话管理 | 新建立即切入并聚焦；完成后的异步命名支持手动命名优先和旧分支校验；删除会话同时清理对应 transcript、步骤、回执、草稿，保留文稿与版本 |
| G04 模型配置 | 复用 `provider-config.js`；将模型列表实现提取到 `shared/model-discovery.cjs` 供两端共用；自动/手动预算、预设高亮、思考强度、保存/测试、Android 原生 HTTPS GET 与分页 |
| 文风、目录和外观 | 根目录 `style.md` 创建/编辑及首次发送快照；层级目录及相对路径文本文件；深浅色/系统主题、三种独立字号复用桌面外观控制器 |
| G05 数据热点 | 移动事务改为 Immer 写时复制；按操作和会话加载，工具提交只加载当前 run；历史回放不重复加载以前各轮累计 transcript 或文稿观察快照；只序列化变化实体 |
| G06 原生查询 | schema v2 增加 session/status 索引、持久化摘要；分页筛选在 SQL 完成，省去传输和解析被排除的大正文；大 JSON 继续分块读以兼容 CursorWindow |
| 渲染热点 | 保留未变化消息 DOM，缓存 Markdown，执行详情按需读取并按版本刷新；50 ms 合并流式事件，折叠思考时不反复绘制全文；合并列表刷新，隔离迟到导航结果 |
| G07 原生验证 | 保留 Node SQLite 合同回归，增加手机宽度真实 Web bundle 界面检查；修正 Android 仪器测试中的模板包名。原生仪器测试和故障注入尚未在设备运行 |
| G08 数据升级 | Android schema v1 升级前关闭连接后保存一致性备份；DDL/摘要回填事务与作品历史拆分 CAS 事务，失败保留旧内容，成功标记避免每次启动重扫历史；迁移/失败重试合同测试通过 |
| G09 构建发行 | APK 名称、界面版本、Android versionName 取根 package.json；versionCode 升至 2；APK 命令只同步 Android，保留旧 APK |

停止、后台中断、15 分钟单轮/1 小时任务上限、20 MB 响应上限、原生密钥存储、五个工具、原子回执、回滚/历史恢复及作品包往返均保留。补上启动尚未完成时的后台取消，确保不再发出模型请求。

Android 继续使用应用私有 SQLite 与系统文件分享，不移植桌面目录监听和 Electron 窗口功能。iOS 仅同步必要的新数据表、版本拒绝及升级备份代码，Swift 语法解析通过；未构建或验收 iOS，新模型列表入口目前仅 Android 开放。

## 验证结果

- `npm run check`：通过。
- `npm test`：**125 项通过，0 失败**（修改前 117 项）。新增覆盖轻量操作读写范围、迁移失败/重试、分支和 transcript 重启恢复、会话删除不误伤文稿及其他会话、两协议估算缓存、自动命名竞态、风格快照、回放投影、启动中断及工具校验失败的事务保存点。
- `npm run test:mobile:ui`：8 组检查通过，使用单独构建的实际移动 bundle、隔离 IndexedDB/Electron 数据目录、390 × 844 窗口。覆盖草稿/快速导航、DOM 身份、详情读取、编辑入口、中文 composition、合并统计/流式、新建删除、风格编辑、主题字号和模型表单。测试注入入口只存在于临时构建，不进入 APK。
- `npm run test:desktop`：现有桌面 UI 检查通过。此次结果另存为 `android-alignment-desktop-ui.json`，保留此前桌面性能报告。
- `npm run mobile:apk`：Android 构建成功；APK v2 签名校验通过，包名 `studio.imagine.mobile`，versionCode 2，versionName 0.6.17，min/target SDK 24/36；所有打包 Web 资源与本次构建逐字节一致。
- `adb devices -l`：空列表。没有执行设备安装、覆盖升级、原生 SQLite/Keystore 故障注入、软键盘/真实中文输入、锁屏强杀、真实供应商请求或手机耗时/峰值内存测量。合同、构建与桌面 WebView 结果不能替代这些验收。

证据：[功能测试](validation/android-alignment-tests.txt)、[UI 检查](validation/android-alignment-ui.json)、[桌面回归](validation/android-alignment-desktop-ui.json)、[构建](validation/android-alignment-build.txt)、[签名](validation/android-alignment-signature.txt)、[APK 元信息](validation/android-alignment-apk.txt)、[资源核对](validation/android-alignment-package.json)。

## 固定数据对比

使用同一生成样本：12 个会话、100 个文档、每文档 1,200 字符；数据 SHA-256 为 `33fb0e7199be09e65d0155d84808dd92cf21f608dddbef0671616b46408758ba`。对照为修改前备份中的真实 Repository 实现。内存行驱动记录实际返回数据的 JSON 字节量，不访问真实作品或模型。

| 操作 | 修改前读取量 | 修改后读取量 | 修改后提交行数 |
| --- | ---: | ---: | ---: |
| 重命名会话 | 9,272,989 bytes | 2,105 bytes | 1 |
| 新建会话 | 9,273,017 bytes | 224 bytes | 2 |
| 选择会话 | 9,273,284 bytes | 157 bytes | 1（UI 偏好） |

在隔离 Electron UI 中，重复刷新未变化消息的 Markdown 调用为 0；280 个连续流式事件合并为 1 次 Markdown 渲染，最终 280 字全部保留。以上证明读写范围与渲染工作量收敛，不代表 Android 真机速度倍数。宿主机 JavaScript 计时仅保存在 [原始流量报告](validation/android-alignment-traffic.json)，不作为手机延迟承诺。

复现：`node scripts/diagnose-mobile-performance.cjs /path/to/baseline`；省略基线路径时只测当前实现。手机设备到位后仍需按 `mobile_ver.md` 的 A01–A19 做原生验收。

## 安装包

`release-mobile/Imagine-0.6.17-build2-debug.apk`，调试签名，与此前 0.1.0 APK 证书相同，可尝试同签名覆盖安装。升级前可先导出作品包；不需要卸载旧应用。schema v2 会拒绝旧版本直接读取，升级备份保留在应用私有目录。

最终 APK：4,518,187 bytes；SHA-256：`18dd48745a67470a9cc5b2713c68c1a98fa5891ec8f09258106bcd88e7e14691`。详见 [最终包核对记录](validation/android-alignment-package.json)。正式签名、商店发布、真机升级与性能验收不在本次自动化完成范围内。
