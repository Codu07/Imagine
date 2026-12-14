# Android 工作台侧栏

2026-10-03，按已确认的 HTML 演示落地。范围是 `src/mobile/` 的实际移动界面与 Android 安装包；桌面界面和数据格式保持兼容。当前目录没有 Git，修改前源码备份为 `/tmp/imagine-android-drawer/before.tgz`。

## 交互与完成标准

- 工作台保留“对话 / 文稿”标签，移除独立会话选择栏与文稿选择栏。标题栏显示当前会话或文稿，副标题显示作品名；文稿编辑入口保留在标题栏。
- 左上角菜单按钮打开侧栏。对话页显示会话列表、新建与当前会话操作；文稿页按文稿真实路径生成可折叠目录，提供新建章节和文件。选择项目后收起侧栏。
- 点击遮罩、关闭按钮、Escape 或 Android 系统返回键收起侧栏。支持应用可接收区域内向右拖动打开、向左拖动收起；不修改 Android 系统手势区域，菜单按钮始终可用。
- 打开侧栏不重建正文、输入框，不读取正文或执行历史。切换会话沿用已有草稿保存、路由竞态隔离和滚动恢复。流式更新保持现有批处理，侧栏列表只在摘要改变时更新。
- 保留作品库、设置、模型选择、参考文稿选择、编辑重发、版本恢复等入口。目录展开状态按作品记录在本机 UI 偏好中。
- 侧栏打开时背景不接受焦点，关闭后恢复入口焦点；动画遵循减少动态效果设置。验证深浅主题、320px 窄屏、默认及最大字号。

## 实施与验证

1. 接入独立侧栏控制器、目录渲染与移动端标题栏；补齐路由和返回键处理。
2. 在实际 Vite 移动 bundle 上检查菜单/拖动、目录层级、草稿/滚动、流式 DOM 身份、返回键和窄屏布局；运行语法检查与移动端回归。
3. 构建并校验 APK、签名和打包资源，记录版本及真机验证边界。

## 实现结果

- `src/mobile/drawer.js`：独立侧栏控制器，侧栏挂在工作区之外；支持按钮、遮罩、Escape、横向指针拖动、拖动取消和焦点限制。垂直移动交给列表滚动，动画遵循系统减少动态效果偏好。
- `src/mobile/app.js`：标题栏及会话/目录列表接入真实 Repository；打开侧栏使用现成摘要，不新增读取。会话选择、新建、改名、删除、目录选择与编辑、参考文稿、作品库和设置均接通。返回键优先收起侧栏；设置返回原工作区。删其他会话保留当前会话与草稿。
- `src/mobile/style.css`：移除独立选择栏，正文增加原选择栏占用的一行空间；侧栏宽度不超过 324px，列表内部可滚动，保留关闭遮罩与底部入口。使用原有主题变量与安全区域。
- 目录折叠状态保存在 `ui_state/navigation:<bookId>`，按作品隔离并恢复。后台新增文稿时只刷新文稿和会话摘要，不读取正文/执行历史，也不替换阅读区。流式消息继续沿用已有 50ms 批处理和 Markdown/DOM 缓存。

## 验证结果

- [语法检查](validation/android-navigation-check.txt)：通过。
- [完整功能回归](validation/android-navigation-tests.txt)：125 项通过、0 失败。
- [实际移动 bundle UI 检查](validation/android-navigation-ui.json)：14 组通过。使用临时 Vite 构建、隔离 IndexedDB 与 Electron 44.4.5，窗口 390×844 和 320×720；测试入口只注入临时 bundle，不进入 APK。
- UI 检查覆盖：无额外读取打开侧栏；输入框、消息、阅读区和未变化侧栏保持 DOM 身份；草稿和非底部滚动位置保持；真实 Chromium 指针事件打开/关闭、垂直移动不误触；遮罩、Escape、返回处理和焦点循环；嵌套路径、目录折叠及重启恢复；选文稿和编辑；参考文稿状态隔离；后台目录/会话标题更新；删其他会话不切走；设置返回原工作区；最大字号、深浅主题和窄屏布局。
- 既有编辑重发、执行记录展开、中文 composition、模型配置和流式检查仍通过：280 个连续流式事件合并为 1 次 Markdown 渲染，输出完整保留。此处是工作量检查，不代表手机上的速度倍数。
- [Android 构建](validation/android-navigation-build.txt)：成功；[APK 签名](validation/android-navigation-signature.txt)、[包元信息](validation/android-navigation-apk.txt)、[逐字节资源核对](validation/android-navigation-package.json)通过。与 versionCode 2 签名证书相同，所有 `mobile/www` 文件与 APK 内 Web 资源一致，无测试注入入口。
- `adb devices -l` 仍为空。尚未在设备安装或覆盖升级；系统边缘返回手势、实际软键盘/中文输入法、横竖屏及低端手机触摸流畅度仍需真机验收。Android 返回入口的动作逻辑已在浏览器检查，不能替代系统级回调验证。此次未做 iOS 构建或设备验收。

实际 bundle 截图：[会话侧栏](validation/android-navigation-sessions.png)、[文稿目录](validation/android-navigation-files.png)、[320px 浅色大字号](validation/android-navigation-narrow.png)、[文稿工作区](validation/android-navigation-document.png)。

## 安装包

固定产物：`release-mobile/Imagine-0.6.17-build3-debug.apk`；常用路径 `release-mobile/Imagine-0.6.17-debug.apk` 当前相同。versionName 0.6.17、versionCode 3、包名 `studio.imagine.mobile`，数据库仍为 schema v2。

文件大小：4,412,172 bytes。SHA-256：`3c6cc9e34ffb7aef00619f0a698e8084b07bb0a1ec850d3f4b08a38be99308ba`。

已保留此前 versionCode 2 APK 为 `release-mobile/Imagine-0.6.17-build2-debug.apk`，并核对其旧校验和未变。新旧包具备同签名覆盖安装条件，不需要卸载旧应用；真实设备升级尚未验证。
