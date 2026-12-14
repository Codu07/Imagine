# Android 输入区按钮整理

日期：2026-10-12。版本：0.6.29 / build 14。

移除输入区参考文稿按钮、相关选择菜单操作及专用样式，让模型名称获得更多空间；输入区只保留一个选择项。文稿目录与编辑入口保留，当前文稿上下文及 Agent 文件工具逻辑不变。

将 `-webkit-tap-highlight-color: transparent` 从 tab 专用规则统一到按钮基类，覆盖模型选择、菜单选项、发送／停止、用量及其他按钮。应用自己的正常／选中／禁用状态与键盘焦点样式继续生效。

## 验证

- `npm run check`、`npm run test:mobile:ui`（20 组）及 `npm run mobile:apk` 通过。
- 320px／390px、浅色／深色下使用 CDP 触摸按下／松开，验证模型按钮、模型菜单选项和发送按钮收到触摸、普通背景不变、默认触摸高亮透明。模型切换保留草稿；发送触发浏览器预览的原生调用保护且保留草稿，没有调用真实供应商。
- 输入区不存在参考文稿按钮，只有模型下拉箭头；底部留白、按钮大小与触控区域保持之前调整后的值。文稿导航、顶部切换、编辑、焦点等现有检查通过。
- 模拟截图、测量与检查输出见 [android-composer-controls](validation/android-composer-controls)。这属于隔离 Electron 中的触摸验证，不代表原生手机触摸录像或真实模型验收。
- APK 签名与 build 13 相同，包内 8 个 Web 资源与构建输出逐字节一致，无测试注入入口。已使用 `adb install -r` 在连接的 Android 16 开发机 `2509FPN0BC` 覆盖安装并启动，回读 versionCode 14。

安装包：`release-mobile/Imagine-0.6.29-build14-debug.apk`。
