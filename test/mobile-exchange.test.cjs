"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { MobileStore } = require("../src/shared/mobile-store.cjs");
const { Store } = require("../src/main/store.cjs");
const { zipSync, strToU8, unzipSync, strFromU8 } = require("fflate");
const exchange = () => import("../src/mobile/exchange.js");
function book() {
  const s = new MobileStore();
  const id = s.createNovel({ title: "可交换作品", idea: "海风" });
  const b = s.getBook(id);
  const mid = s.startMessage({
    novelId: id,
    sessionId: b.activeSessionId,
    text: "写作",
    runId: "logical-run",
  });
  s.initRun(id, mid, "openai", []);
  const call = {
    id: "native-call-id",
    name: "Write",
    arguments: JSON.stringify({ file_path: "正文/新章.md", content: "一封信" }),
  };
  s.saveAssistantStep(
    id,
    mid,
    {
      text: "",
      calls: [call],
      assistantMessage: {
        role: "assistant",
        tool_calls: [
          {
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: call.arguments },
          },
        ],
      },
    },
    b.documents,
  );
  s.executeTool(id, mid, call, b.documents);
  const saved = s.getBook(id); saved.sessions.forEach(s => { s.engine = "legacy"; }); return saved;
}
test("mobile -> desktop -> mobile ZIP roundtrip preserves work and remaps entity IDs", async () => {
  const { exportProject, importProject } = await exchange();
  const original = book();
  const bytes = await exportProject(original);
  const imported = await importProject(bytes);
  assert.notEqual(imported.id, original.id);
  assert.notEqual(imported.documents[0].id, original.documents[0].id);
  assert.equal(imported.documents.at(-1).content, "一封信");
  assert.equal(imported.agentRuns[0].steps[0].calls[0].id, "native-call-id");
  assert.equal(
    imported.agentRuns[0].steps[0].assistantMessage.tool_calls[0].id,
    "native-call-id",
  );
  assert.equal(
    imported.agentRuns[0].receipts["native-call-id"].documentId,
    imported.documents.at(-1).id,
  );
  assert.equal(imported.messages[0].status, "interrupted");
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), "imagine-mobile-exchange-"),
  );
  let store;
  try {
    const folder = path.join(dir, "project");
    fs.mkdirSync(folder);
    for (const [name, data] of Object.entries(
      unzipSync(await exportProject(imported)),
    )) {
      const dest = path.join(folder, name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, data);
    }
    store = new Store(path.join(dir, "desktop"));
    const id = store.openProject(folder);
    assert.equal(
      store.getBook(id).documents.find((d) => d.path === "正文/新章.md")
        .content,
      "一封信",
    );
    const again = await importProject(await exportProject(store.getBook(id)));
    assert.ok(again.history.length >= imported.history.length);
    assert.equal(again.sessions.length, original.sessions.length);
  } finally {
    store?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("reject path traversal, duplicate canonical names, corrupt hashes and unsupported versions", async () => {
  const { exportProject, importProject } = await exchange();
  await assert.rejects(
    importProject(zipSync({ "../outside.md": strToU8("x") })),
    /不安全/,
  );
  await assert.rejects(
    importProject(zipSync({ "a.md": strToU8("x"), "A.md": strToU8("y") })),
    /重复/,
  );
  const files = unzipSync(await exportProject(book()));
  files["正文/新章.md"] = strToU8("篡改");
  await assert.rejects(importProject(zipSync(files)), /校验/);
  const m = JSON.parse(strFromU8(files["manifest.json"]));
  m.formatVersion = 99;
  files["manifest.json"] = strToU8(JSON.stringify(m));
  await assert.rejects(importProject(zipSync(files)), /版本/);
});
test("plain Markdown archive imports as new work; credentials never in package", async () => {
  const { importProject, exportProject } = await exchange();
  const b = await importProject(
    zipSync({ "story/正文/第一章.md": strToU8("Hello") }),
  );
  assert.equal(b.documents[0].path, "正文/第一章.md");
  assert.equal(b.documents[0].content, "Hello");
  b.projectPath = "/secret/local/path";
  const files = unzipSync(await exportProject(b));
  assert.equal(
    strFromU8(files[".imagine/project.json"]).includes("/secret/local/path"),
    false,
  );
});

test('complete package remaps and restores document and session drafts atomically', async () => {
  const { exportProject, importProject } = await exchange();
  const { fixture } = require('./contracts/mobile-fixture.cjs');
  const original = book();
  const drafts = [{ id:original.documents[0].id, novelId:original.id, baseRevision:original.documents[0].revision, content:'未提交文稿' }, { sessionId:original.activeSessionId, novelId:original.id, content:'未发送消息' }];
  const imported = await importProject(await exportProject(original, drafts));
  const { repo } = await fixture();
  await repo.importBook(imported);
  assert.equal((await repo.get('drafts','document:'+imported.documents[0].id)).content,'未提交文稿');
  assert.equal((await repo.get('drafts','session:'+imported.activeSessionId)).content,'未发送消息');
});
