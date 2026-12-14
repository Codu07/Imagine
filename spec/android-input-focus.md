# Android 输入区焦点修正

日期：2026-10-12。版本：0.6.29 / build 9。

用户截图中的内层绿色胶囊框来自全局 `textarea:focus-visible` 的 2px outline。文本输入聚焦时会使用该样式，原有 `.compose textarea:focus-visible` 只将 outline 向内偏移，并没有取消它；输入区外框与文本区轮廓因此同时出现。

`src/mobile/style.css` 将输入区焦点提示放到 `.composer-box:focus-within`，仅移除其中 textarea 的 outline。其他输入控件与按钮仍使用各自的焦点提示。外框通过颜色与阴影变化提示焦点，不改变尺寸、模型选项间距或圆形发送按钮。

## 验证

- `npm run check` 通过。
- `npm run test:mobile:ui` 18 组通过。新增 320px / 390px、浅色 / 深色、448px 可视高度下的聚焦回归：textarea 确实匹配 `:focus-visible` 且无内部 outline；外框变色，失焦恢复；框高始终 86px；按钮焦点轮廓保留。
- 上述界面检查运行于隔离 Electron 生产构建，使用焦点模拟激活隐藏窗口中的焦点样式，不代表原生输入法验收。截图和测量在 [android-input-focus](validation/android-input-focus)。
- `npm run mobile:apk` 构建通过，签名与 build 8 相同，APK 内 8 个 Web 资源逐字节匹配构建输出，未包含测试注入入口，画笔图标仍与桌面原图一致。
- 已在已连接的 Android 16 开发机 `2509FPN0BC` 上以 `adb install -r` 成功覆盖安装，回读版本号 9，启动结果 `Status: ok`。本轮没有进行原生中文输入法、真实模型或生命周期测试。

安装包：`release-mobile/Imagine-0.6.29-build9-debug.apk`。

## build 10：取消外框高亮

按用户后续反馈，删除 `.composer-box:focus-within` 的边框变色与阴影。文本区继续不显示内部 outline，输入时保持普通外框。

现有聚焦回归更新为断言聚焦前后边框相同、外框无阴影。浅色 / 深色、320px / 390px 共 4 种组合通过，全部 18 组界面检查、语法检查、APK 构建与签名校验通过。APK 内 Web 资源与构建输出匹配。结果与模拟截图在 [android-neutral-composer](validation/android-neutral-composer)。

`release-mobile/Imagine-0.6.29-build10-debug.apk` 已覆盖安装到同一 Android 16 开发机，并回读 versionCode 10，启动成功。未增加原生输入法验收。

## build 11：缩小按钮并增加框外底部间距

发送／停止按钮保持 44px 触控区域，使用 4px 透明边框将可见圆形缩为 36px，图标从 20px 缩为 18px。输入区 footer 的底部 padding 从 4px 增至 16px；输入框内部高度与模型标签位置不变。系统安全区继续由 `.shell` 处理，不重复叠加。

18 组界面检查、语法检查及 APK 构建通过。320px / 390px 下测得圆形 36px、图标 18px、框外底部留白 16px，触控区域仍为 44px；浅色 / 深色短视口聚焦检查通过。模拟截图与测量见 [android-composer-spacing](validation/android-composer-spacing)。

`release-mobile/Imagine-0.6.29-build11-debug.apk` 签名与 build 10 相同，包内 Web 资源与构建输出匹配，已在同一开发机成功覆盖安装、回读 versionCode 11 并启动。本轮没有新增原生输入法验收。
