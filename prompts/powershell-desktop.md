在当前作品中浏览目录、查找文件和检索文本。把 PowerShell 命令写入 `command`，每次调用都从作品根目录开始。

- 列出当前目录用 `Get-ChildItem -LiteralPath '.' -Name`。
- 查找正文目录下的 Markdown 文件用 `Get-ChildItem -LiteralPath '正文' -Recurse -File -Filter '*.md'`。
- 在正文中查找人物名用 `Get-ChildItem -LiteralPath '正文' -Recurse -File -Filter '*.md' | Select-String -SimpleMatch -Pattern '林舟' -Encoding UTF8`。
- 限制结果数量时，在管道末尾加 `| Select-Object -First 20`。

如果已安装 ripgrep，也可用 `rg --files -g '*.md' -- '正文'` 查找文件，用 `rg -n -F -- '林舟' .` 检索全书，或用 `rg -n -- '林舟|林船' '正文'` 做正则检索。退出码 1 表示没有匹配。

优先使用完整的 PowerShell 命令名。用单引号包住含空格的路径。将结果交给文件工具时，使用作品内的相对路径，例如 `正文/第一章.md`。
