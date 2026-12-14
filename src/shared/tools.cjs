"use strict";
const schema = (properties, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const file = {
  type: "string",
  description:
    "当前小说项目内的相对文件路径，例如 正文/第二章.md。禁止绝对路径和 ..。",
};
const TOOLS = [
  {
    name: "Write",
    description:
      "写入 UTF-8 文本。文件不存在则创建，存在则完整覆盖，自动创建父目录。需要保留原有内容时先 Read。返回 success 和错误信息，成功的修改立即保存并可回滚。",
    parameters: schema({
      file_path: file,
      content: { type: "string", description: "完整文件内容。" },
    }),
  },
  {
    name: "Edit",
    description:
      "将目标文件中唯一匹配的 old_string 替换为 new_string。old_string 不能为空；找不到或匹配多处时失败且不修改文件。",
    parameters: schema({
      file_path: file,
      old_string: { type: "string" },
      new_string: { type: "string" },
    }),
  },
  {
    name: "Read",
    description:
      "读取 UTF-8 文本。可指定从 1 开始的 start_line 和 max_lines（最多 2000）；省略时读取完整文件。返回内容、行号范围、总行数与 truncated。",
    parameters: schema(
      {
        file_path: file,
        start_line: { type: "integer", minimum: 1 },
        max_lines: { type: "integer", minimum: 1, maximum: 2000 },
      },
      ["file_path"],
    ),
  },
  {
    name: "Search",
    description:
      "在当前作品文件中搜索普通文本（非正则）。默认忽略大小写，按命中行返回文件路径、行号和前后两行上下文。path 可限定文件或目录。不搜索聊天记录。truncated 表示结果或扫描范围受限，应缩小范围继续。",
    parameters: schema(
      {
        query: { type: "string", maxLength: 1000 },
        path: {
          type: "string",
          description: "项目内相对文件或目录路径，省略或 . 表示整个作品。",
        },
        case_sensitive: { type: "boolean", default: false },
        max_results: { type: "integer", minimum: 1, maximum: 100, default: 20 },
      },
      ["query"],
    ),
  },
  {
    name: "List",
    description:
      "递归列出当前小说项目的所有文件和目录，包含树形目录结构；不返回文件正文。",
    parameters: schema({}),
  },
];
function publicResult(receipt) {
  const { observation, ...result } = receipt;
  return result;
}
function toolMessages(protocol, calls, receipts) {
  if (protocol === "anthropic")
    return [
      {
        role: "user",
        content: calls.map((call) => {
          const result = publicResult(receipts[call.id]);
          return {
            type: "tool_result",
            tool_use_id: call.id,
            content: JSON.stringify(result),
            is_error: !result.success,
          };
        }),
      },
    ];
  return calls.map((call) => ({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(publicResult(receipts[call.id])),
  }));
}
module.exports = { TOOLS, toolMessages, publicResult };
