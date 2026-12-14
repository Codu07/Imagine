"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const { MobileAgent } = require("../src/shared/mobile-agent.cjs");
const { fixture } = require("./contracts/mobile-fixture.cjs");
const prompt = "You are Imagine. {{WORK_METADATA}}";
const provider = {
  id: "p",
  protocol: "openai",
  name: "test",
  baseUrl: "https://example.com",
  model: "test",
  maxTokens: 8192,
  contextTokens: 512000,
};
const transport = { fetchFor: () => null };
const result = (text, calls = []) => ({
  text,
  reasoning: "",
  calls,
  assistantMessage: {
    role: "assistant",
    content: text,
    ...(calls.length
      ? {
          tool_calls: calls.map((c) => ({
            id: c.id,
            type: "function",
            function: { name: c.name, arguments: c.arguments },
          })),
        }
      : {}),
  },
});
test("agent multi-round writes, completes and persists native tool transcript", async () => {
  const { repo, id, book } = await fixture();
  let count = 0;
  const agent = new MobileAgent(repo, transport, prompt, () => {}, {
    generate: async () =>
      ++count === 1
        ? result("", [
            {
              id: "write",
              name: "write",
              arguments: JSON.stringify({
                path: "正文/新章.md",
                content: "海风吹来。",
              }),
            },
          ])
        : result("已写好"),
  });
  await agent.start(
    { novelId: id, sessionId: book.activeSessionId, text: "写一章" },
    provider,
  );
  await agent.active.promise;
  const b = (await repo.book(id)).book;
  assert.equal(b.documents.at(-1).content, "海风吹来。");
  assert.equal(b.messages[0].status, "done");
  assert.equal(
    b.piEntries.some((r) => r.entry.message?.role === "toolResult"),
    true,
  );
});
test("cancel after committed tool then continue does not duplicate the write", async () => {
  const { repo, id, book } = await fixture();
  let count = 0;
  const agent = new MobileAgent(
    repo,
    transport,
    prompt,
    (e) => {
      if (e.type === "tool") void agent.cancel("interrupted");
    },
    {
      generate: async () =>
        ++count === 1
          ? result("", [
              {
                id: "w",
                name: "write",
                arguments: JSON.stringify({
                  path: "正文/续写.md",
                  content: "一次写入",
                }),
              },
            ])
          : result("结束"),
    },
  );
  const messageId = await agent.start(
    { novelId: id, sessionId: book.activeSessionId, text: "写作" },
    provider,
  );
  await agent.active.promise;
  const before = (await repo.book(id)).book;
  assert.equal(before.history.length, 1);
  agent.emit = () => {};
  await agent.start(
    { novelId: id, sessionId: book.activeSessionId, retryMessageId: messageId },
    provider,
  );
  await agent.active.promise;
  const after = (await repo.book(id)).book;
  assert.equal(after.history.length, 1);
  assert.equal(after.messages[0].status, "done");
  assert.equal(after.agentRuns[0].id, before.agentRuns[0].id);
  assert.ok(after.agentRuns[0].attemptId);
});
test("app-wide lock rejects concurrent sends and failure retains no partial tool", async () => {
  const { repo, id, book } = await fixture();
  let reject;
  const agent = new MobileAgent(repo, transport, prompt, () => {}, {
    generate: () => new Promise((_, r) => (reject = r)),
  });
  await agent.start(
    { novelId: id, sessionId: book.activeSessionId, text: "写作" },
    provider,
  );
  await assert.rejects(
    agent.start(
      { novelId: id, sessionId: book.activeSessionId, text: "再写" },
      provider,
    ),
    /已有/,
  );
  while (!reject) await new Promise((r) => setTimeout(r, 1));
  reject(new Error("连接提前结束"));
  await agent.active.promise;
  const b = (await repo.book(id)).book;
  assert.equal(b.history.length, 0);
  assert.equal(b.messages[0].status, "failed");
});
