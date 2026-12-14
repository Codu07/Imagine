import fs from 'node:fs';
import { createBashToolDefinition, createEditToolDefinition, createWriteToolDefinition, DefaultResourceLoader, SettingsManager } from '@earendil-works/pi-coding-agent';
import { atomicWrite } from '../project-files.cjs';

export const WRITING_TOOLS = ['read', 'bash', 'edit', 'write'];

// Pi handles matching and replacement. Check the actual final text once for both tools.
async function writeFile(file, content) {
  if (content.length > 200000 || content.includes('\0')) throw new Error('写入内容须为不超过 200000 字符的文本');
  atomicWrite(file, content);
}

export function writingPrompt(title, styleGuide) {
  let prompt = fs.readFileSync(new URL('../../../prompts/writing-agent-desktop.md', import.meta.url), 'utf8')
    .replace('{{WORK_METADATA}}', () => JSON.stringify({ 作品名: title }));
  if (styleGuide) prompt += '\n\n# 文章风格指引（当前会话首次发送时的 style.md 快照）\n\n' + styleGuide;
  return prompt;
}
export async function writingResources({ cwd, agentDir, title, styleGuide, extensions }) {
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false }, retry: { enabled: false }, cacheWarming: 'off',
    enableSkillCommands: false, packages: [], extensions: [], skills: [], prompts: [], themes: [],
  });
  // Discovery runs in our empty private directory, never in the manuscript
  // folder. Only the explicit factories below execute code.
  const resourceLoader = new DefaultResourceLoader({
    cwd: agentDir, agentDir, settingsManager, extensionFactories: extensions,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPromptOverride: () => writingPrompt(title, styleGuide),
    appendSystemPromptOverride: () => [], agentsFilesOverride: () => ({ agentsFiles: [] }),
  });
  await resourceLoader.reload();
  const errors = resourceLoader.getExtensions().errors;
  if (errors.length) throw new Error('写作扩展加载失败：' + errors.map(e => e.error).join('；'));
  // Extend Pi's native declaration before it computes the prompt and token budget.
  const bash = createBashToolDefinition(cwd, {
    commandPrefix: settingsManager.getShellCommandPrefix(),
    shellPath: settingsManager.getShellPath(),
  });
  bash.description += '\n\n' + fs.readFileSync(new URL('../../../prompts/bash-desktop.md', import.meta.url), 'utf8').trim();
  const edit = createEditToolDefinition(cwd, { operations: {
    access: file => fs.promises.access(file, fs.constants.R_OK | fs.constants.W_OK),
    readFile: file => fs.promises.readFile(file), writeFile,
  } });
  const write = createWriteToolDefinition(cwd, { operations: {
    mkdir: dir => fs.promises.mkdir(dir, { recursive: true }), writeFile,
  } });
  return { resourceLoader, settingsManager, customTools: [bash, edit, write] };
}
