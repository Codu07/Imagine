# Android 与桌面图标一致

2026-10-12，Android 0.6.29 / build8。

原 Android manifest 直接指向旧绿色 `drawable/imagine_icon.png`；其余启动图标仍为 Capacitor 模板。桌面使用 `assets/icon-source.png` 生成的透明画笔 `assets/icon.png`。

现在 Android 的 `drawable-nodpi/imagine_icon.png` 直接复制桌面 PNG，未重绘或修改图像。应用与圆形启动入口改为 mipmap：Android 8+ 使用深色背景和画笔前景的自适应图标，Android 7 使用同源图案的普通／圆形回退资源。移除旧绿色和模板启动图标。前景留边通过 XML 配置；非透明主体位于半径 32.22dp 内，满足 66dp 安全区域。规范依据：[Android adaptive icons](https://developer.android.com/develop/ui/compose/system/icon_design_adaptive)。

`scripts/sync-android-icon.cjs` 是唯一同步入口：`npm run icons:android` 可单独执行，`npm run icons` 和 APK 构建会自动执行，避免两端再次不同步。

验证：语法检查、Gradle 构建、APK 签名校验通过；包内图标与桌面 PNG 逐字节相同，Web 资源同样匹配。build8 已通过 `adb install -r` 安装到当前开发机，包管理器确认 versionCode 8。Android 7 回退与其他厂商 launcher 尚未实机验证；不将资源检查视为所有启动器的视觉验收。

桌面／Android 图标 SHA-256：`1c10086281bb03844143c5402adf335137f61e5f33dfffc162d86efc6be94dfa`。

APK：`release-mobile/Imagine-0.6.29-build8-debug.apk`，SHA-256 `3b5849c10dd087d22ca6f0fc54d55b0fd8afd8d1020e469ab91714b1a5dfa1e5`。签名与 build7 一致。
