# Imagine 原型

无构建依赖的静态交互原型，入口为 `dist/index.html`。

本地运行：

```sh
python3 -m http.server 4173 --bind 127.0.0.1 --directory dist
```

浏览器打开 http://127.0.0.1:4173。

AI 使用预设模拟回复。模型配置只演示交互，不发送 API 请求，不保存 API Key。小说、修改提案和最近 20 个版本保存在当前浏览器 localStorage；清除浏览器数据会丢失，请使用导出功能备份。

推荐体验：雾海来信 → 查看已写入修改 → 回滚本次修改 → 剧情大纲 → 版本记录 → 正文续写。
