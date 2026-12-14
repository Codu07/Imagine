# Android 顶部切换框

日期：2026-10-12。版本：0.6.29 / build 12。

顶部对话／文稿切换框与选中项的圆角从 10px 改为 22px，与输入框相同。文稿编辑按钮通过 `shell` 的 `beforeTabs` 插槽移至切换框左侧，右侧仅保留与对话页相同的更多按钮。标题区域自适应剩余宽度，切换框不再被右侧新增的编辑按钮挤动。DOM 顺序与视觉顺序一致。

## 验证

- `npm run check`、`npm run test:mobile:ui`（19 组）及 `npm run mobile:apk` 通过。
- 隔离 Electron 生产构建中，浅色／深色、320px／390px 组合均验证了对话→文稿→编辑→返回→对话。编辑入口有效，顶部不溢出，触控区域仍至少 44px。
- 切换框始终为 88×44px、22px 圆角。390px 窗口下两个页面的坐标均为 (248, 8)，320px 下均为 (178, 8)。截图和测量见 [android-header-tabs](validation/android-header-tabs)。
- APK 签名与 build 11 相同，包内 8 个 Web 资源与构建输出逐字节匹配，未包含测试注入入口。
- 已使用 `adb install -r` 覆盖安装到已连接的 Android 16 开发机 `2509FPN0BC`，回读 versionCode 12，启动返回 `Status: ok`。界面交互验收来自上述模拟环境，本轮未新增原生输入法或真实供应商验收。

安装包：`release-mobile/Imagine-0.6.29-build12-debug.apk`。

## build 13：关闭触摸闪光

用户反馈切换按钮在按下时闪一下。原样式未设置 `-webkit-tap-highlight-color`，触摸回归测得默认值 `rgba(0, 0, 0, 0.18)`；修正为 `.tabs button` 的该属性为 `transparent`，不修改选中项背景或键盘焦点样式。

顶部回归改用 CDP `touchStart` / `touchEnd`，确认目标收到触摸事件、按住时普通背景不变、tap highlight 完全透明、松手后正常切换。浅色／深色、320px／390px、双向切换通过，同时继续验证坐标稳定与编辑入口。修正前的检查在 [android-tab-touch-before](validation/android-tab-touch-before) 因非透明高亮失败；修正后 19 组界面检查通过，测量与按住时截图见 [android-tab-touch](validation/android-tab-touch)。这属于 Electron 触摸模拟验证，不是手机实测闪烁录像。

语法检查、APK 构建、签名及包内资源匹配通过。`release-mobile/Imagine-0.6.29-build13-debug.apk` 已在同一开发机覆盖安装并启动，回读 versionCode 13。
