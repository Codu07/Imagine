// Local ReAct-loop UI verification only. Never calls a real provider.
const http = require('node:http');
const event = data => 'data: ' + JSON.stringify(data) + '\n\n';
const operations = [
  process.platform === 'win32' ? ['powershell', { command: 'Get-ChildItem -Name' }] : ['bash', { command: 'ls -1' }],
  ['write', { path: '正文/第二章.md', content: '海雾来了。林深握紧怀表。' }],
  ['read', { path: '正文/第二章.md' }],
  ['edit', { path: '正文/第二章.md', edits: [{ oldText: '海雾来了', newText: '海雾散去' }] }],
  ['read', { path: '正文/第二章.md' }]
];
http.createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/chat/completions') { res.writeHead(404); res.end(); return; }
  let raw = ''; req.on('data', chunk => raw += chunk); req.on('end', () => {
    try {
      const input = JSON.parse(raw); const count = input.messages.filter(m => m.role === 'tool').length;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (!input.tools?.length) { res.end(event({ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n'); return; }
      if (count >= operations.length) { res.end(event({ choices: [{ delta: { content: '已完成目录检查、新建第二章、读取与局部修改，并再次读取核对。正文已保存。' }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n'); return; }
      const [name, args] = operations[count], json = JSON.stringify(args);
      const frames = [event({ choices: [{ delta: { content: '正在执行 ' + name + '。' } }] }), event({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'mock-' + count, function: { name, arguments: json.slice(0, 12) } }] } }] }), event({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: json.slice(12) } }] }, finish_reason: 'tool_calls' }] }), 'data: [DONE]\n\n'];
      let i = 0; const timer = setInterval(() => { res.write(frames[i++]); if (i === frames.length) { clearInterval(timer); res.end(); } }, 120);
      res.on('close', () => clearInterval(timer));
    } catch { res.end(); }
  });
}).listen(4189, '127.0.0.1', () => console.log('ReAct mock API: http://127.0.0.1:4189'));
