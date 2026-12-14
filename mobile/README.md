# Imagine Android

当前版本 **0.6.29 / build 15**（2026-10-12），对照桌面 0.6.29 更新，并重新整理手机界面。

## 安装包

- 固定包：`release-mobile/Imagine-0.6.29-build15-debug.apk`。
- 构建输出：`release-mobile/Imagine-0.6.29-debug.apk`，与固定包内容相同。
- 包名 `studio.imagine.mobile`，versionCode 15，最低 API 24、目标 API 36。
- 调试签名与之前 build 14 相同，具备覆盖安装条件。旧 APK 均保留；这不是正式签名发行包。

升级前建议导出完整作品包，然后直接覆盖安装，不要卸载旧应用。数据库会升级至 schema v3，旧版应用不能打开新数据；原生升级前保留 `imagine.db.pre-pi-v3.bak`，其中只包含升级前数据。正式备份仍以导出的作品包为准。

```sh
adb install -r release-mobile/Imagine-0.6.29-build15-debug.apk
```

构建和签名通过不能替代覆盖安装、原生 SQLite/Keystore、中文输入法、锁屏/强杀或真实供应商验收。build 15 已完成构建与校验，安装时开发机断开，待重新连接后覆盖安装。结果见 [就地模型菜单验证记录](../spec/android-inline-model-menu.md)，此前迭代见 [输入区按钮](../spec/android-composer-controls.md)、[顶部切换](../spec/android-header-tabs.md) 与 [输入区](../spec/android-input-focus.md)。

## 本次更新

- build 15：模型选择在输入框上方就地展开，标记当前模型，支持点击外部／返回关闭、列表滚动和模型设置入口；选择后局部更新名称与用量，保留输入内容、光标及聊天滚动位置。
- build 14：移除输入区参考文稿选项，仅保留模型选择；统一关闭按钮的默认触摸高亮，覆盖模型菜单、发送／停止及用量等按钮。
- build 13：关闭顶部切换按钮的 WebView 默认触摸高亮，避免按下时出现额外闪光；选中项底色、大圆角和固定位置保持不变。
- build 12：顶部对话／文稿切换采用与输入框一致的 22px 大圆角；编辑按钮移到切换框左侧，切换框与右侧更多按钮在两个页面中位置一致。
- build 11：发送／停止按钮的圆形背景从 44px 缩为 36px，图标缩为 18px，保留 44px 触控区域；输入框外侧底部留白从 4px 增为 16px，内部间距不变。
- build 10：去掉输入区外框的聚焦高亮与阴影，输入时保持普通边框。
- build 9：修正输入聚焦时的双层高亮框。焦点提示统一到整个输入区外框，文本区不再单独描边；按钮仍保留键盘焦点提示，输入区高度与工具行间距不变。
- build 8：Android 启动图标复用桌面 `assets/icon.png` 的画笔原图，支持自适应与圆形图标。`npm run icons` 与 APK 构建都会同步 Android 原图，`npm run icons:android` 可单独同步。
- build 7：修正 44px 工具按钮内部的文字对齐，减少模型选项到底边的实际空白；参考文稿与模型选择使用一致的 SVG 下拉箭头，不再受字体字符基线影响。
- build 6：进一步缩减输入区内部与底部留白，发送／停止按钮改为圆形，保留 44px 点击区域。
- build 5：作品列表替代大卡片，对话／文稿切换并入顶栏；模型与参考文稿合并到输入框工具行，用量百分比点按展开。思考／工具记录与文稿修改默认折叠，正文保持 14px，常用按钮保留 44px 点击区域。输入框自适应行高，支持窄屏、深色和浅色。见 [紧凑界面记录](../spec/android-compact-ui.md)。
- 新对话使用 **Pi Agent Core 1.1.0**，由 Pi 管理循环、工具顺序执行、事件和取消。桌面使用同版本 Pi Coding Agent SDK；Android WebView 不提供 Node 文件系统/子进程，因此使用 SQLite 会话树和作品工具适配，不运行完整桌面 SDK。
- 共用桌面写作提示词、OpenAI/Anthropic 历史协议转换、供应商用量归一化及输出预算。支持 `read / ls / find / grep / edit / write`，`edit` 可在同一次调用中原子替换多处文本。
- Pi 原始消息树与 UI 展示记录分开存储，编辑重发保留历史分支；停止和恢复保留已提交正文与版本，未知工具不会自动重放。
- 旧引擎会话自动封存，只读保留消息、思考和工具记录，提供“新建对话”。作品文稿、手动编辑、版本恢复不受影响。
- 思考与工具按轮次查看；工具卡片可直接预览文稿，保留输入草稿和滚动。展示上下文估算、输出预算及包含历史分支的累计用量。
- 支持桌面新版完整作品包（manifest v2 / project v3 / Pi JSONL）双向交换。导入生成独立副本，包含正文、会话分支、版本与草稿；不会自动同步。
- Pi 按需加载；正常启动跳过已完成会话的重建，输入统计复用缓存，继续保留 50 ms 流式合并、Markdown/DOM 缓存及中文 composition 保护。

手机版工具访问当前作品中的 Markdown/txt 文稿。`grep` 支持文字与简单正则（字符类、锚点、选择），不支持可能阻塞 WebView 的重复/分组/回溯表达式；可改用 `literal:true`。`edit` 使用唯一精确匹配，不包含桌面原生工具的模糊匹配容错。图片会话、压缩摘要或未知的 Pi 会话条目会明确拒绝导入，避免静默丢失上下文。

用量估算是与 Pi 1.1.0 文本估算函数做过一致性测试的移动实现，不是精确 tokenizer。缺失或部分供应商计数标为不完整；部分用量保存为独立 Pi usage 条目，避免作为上下文基线。

## 构建与验证

在根目录执行，需要 Node 22+、JDK 21、Android SDK Platform 36 / Build Tools 36.0.0。根目录 lockfile 固定依赖。

```sh
npm ci
npm run check
npm test
npm run test:mobile:ui
npm run mobile:apk
```

脚本优先读取 `JAVA_HOME` / `ANDROID_HOME`，也支持工作区 `.mobile-tools/jdk/Contents/Home` 和 `.mobile-tools/sdk`。`mobile:apk` 构建 Web 资源、同步 Android、运行 Gradle，再复制 APK 到 `release-mobile/`。首次构建需下载依赖。

正式签名：设置 `IMAGINE_KEYSTORE`、`IMAGINE_STORE_PASSWORD`、`IMAGINE_KEY_ALIAS`、`IMAGINE_KEY_PASSWORD` 后执行 `npm run mobile:apk -- --release`；不要提交签名文件或密码。

```sh
npm run mobile:dev
```

浏览器预览使用独立 IndexedDB，不能保存密钥或直接调用供应商。交互自动化使用隔离数据和模拟响应；不等价于真机运行。iOS 只维护共享格式与桥接源码，未进行 Xcode 构建和真机验收。

## 数据与源码

- `src/shared/mobile-pi-runtime.mjs`：Pi 公共 Agent 接入、取消、预算和事件结算。
- `src/shared/mobile-pi-session.cjs`：Pi 分支、消息投影、恢复与条目校验。
- `src/shared/mobile-pi-tools.cjs`：SQLite 作品工具，文稿/版本/回执同一事务提交。
- `src/shared/pi-wire.mjs`、`pi-usage-common.mjs`：与桌面共用的协议和计数规则。
- `src/shared/repository.cjs`：按会话读取与 CAS 增量提交，Pi 条目独立表。
- `src/mobile/`：手机 UI、侧栏、文稿编辑与作品包。
- `src/adapters/mobile/native.js` 与 Android `ImagineNativePlugin.java`：原生数据库、密钥和 HTTPS。

作品保存在应用私有 SQLite，API Key 使用系统安全存储，Android 系统自动备份关闭。卸载会删除本机数据；导出的作品 ZIP 包包含明文文稿，不包含模型配置和密钥。

本次差异、验收矩阵及包校验：[Android Pi 对齐记录](../spec/android-pi-alignment.md)。此前实现保留在 [0.6.17 对齐记录](../spec/android-desktop-alignment.md) 和 [侧栏记录](../spec/android-navigation-drawer.md)。
