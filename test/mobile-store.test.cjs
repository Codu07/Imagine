"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const { Repository } = require("../src/shared/repository.cjs");
const { MobileStore } = require("../src/shared/mobile-store.cjs");
// This adapter exercises the same row/CAS transaction contract against actual
// SQLite. Android's Java adapter additionally needs device fault injection.
const {
  SQLiteDriver,
  fixture,
  start,
} = require("./contracts/mobile-fixture.cjs");
test("mobile SQLite transaction: document, history and receipt commit together; duplicate is a no-op", async () => {
  const { repo, id, book } = await fixture();
  const mid = await start(repo, id, book);
  const doc = book.documents[0],
    call = {
      id: "tool-1",
      name: "Write",
      arguments: JSON.stringify({ file_path: doc.path, content: "修改后" }),
    };
  const one = await repo.invoke(
    id,
    "executeTool",
    id,
    mid,
    call,
    book.documents,
  );
  const two = await repo.invoke(
    id,
    "executeTool",
    id,
    mid,
    call,
    book.documents,
  );
  assert.deepEqual(two, one);
  const after = (await repo.book(id)).book;
  assert.equal(after.documents[0].content, "修改后");
  assert.equal(after.history.length, 1);
  assert.equal(
    after.agentRuns[0].receipts["tool-1"].changeId,
    after.history[0].id,
  );
});
test("native-contract commit failure publishes no half document or receipt", async () => {
  const { repo, driver, id, book } = await fixture();
  const mid = await start(repo, id, book);
  const before = (await repo.book(id)).book;
  driver.fail = true;
  await assert.rejects(
    repo.invoke(
      id,
      "executeTool",
      id,
      mid,
      {
        id: "x",
        name: "Write",
        arguments: JSON.stringify({
          file_path: book.documents[0].path,
          content: "不应出现",
        }),
      },
      book.documents,
    ),
    /磁盘满/,
  );
  driver.fail = false;
  assert.deepEqual((await repo.book(id)).book, before);
});
test("mobile stale edits, exact Edit and path conflicts preserve manuscripts", async () => {
  const { repo, id, book } = await fixture();
  const mid = await start(repo, id, book),
    doc = book.documents[0];
  await repo.invoke(id, "editDocument", {
    novelId: id,
    documentId: doc.id,
    content: "甲甲",
    expectedRevision: doc.revision,
  });
  const stale = await repo.invoke(
    id,
    "executeTool",
    id,
    mid,
    {
      id: "stale",
      name: "Write",
      arguments: JSON.stringify({ file_path: doc.path, content: "陈旧" }),
    },
    book.documents,
  );
  assert.equal(stale.success, false);
  const current = (await repo.book(id)).book;
  const repeated = await repo.invoke(
    id,
    "executeTool",
    id,
    mid,
    {
      id: "repeated",
      name: "Edit",
      arguments: JSON.stringify({
        file_path: doc.path,
        old_string: "甲",
        new_string: "乙",
      }),
    },
    current.documents,
  );
  assert.equal(repeated.success, false);
  const invalid = await repo.invoke(
    id,
    "executeTool",
    id,
    mid,
    {
      id: "bad",
      name: "Write",
      arguments: JSON.stringify({ file_path: "../outside.md", content: "x" }),
    },
    current.documents,
  );
  assert.equal(invalid.success, false);
  assert.equal((await repo.book(id)).book.documents[0].content, "甲甲");
});
test("restart interrupts a running message and retains receipt; independent session pagination", async () => {
  const { repo, driver, id, book } = await fixture();
  const mid = await start(repo, id, book);
  await repo.invoke(id, "createSession", { novelId: id, title: "第二对话" });
  const next = new Repository(driver);
  await next.open();
  const after = (await next.book(id)).book;
  assert.equal(after.messages.find((m) => m.id === mid).status, "interrupted");
  assert.equal((await next.messages(id, book.activeSessionId)).length, 1);
  assert.equal((await next.messages(id, after.activeSessionId)).length, 0);
});
test("rollback conflict does not overwrite newer text; restoring preserves conversation", async () => {
  const { repo, id, book } = await fixture();
  const doc = book.documents[0];
  const h = await repo.invoke(id, "editDocument", {
    novelId: id,
    documentId: doc.id,
    content: "v2",
    expectedRevision: doc.revision,
  });
  let b = (await repo.book(id)).book;
  await repo.invoke(id, "editDocument", {
    novelId: id,
    documentId: doc.id,
    content: "v3",
    expectedRevision: b.documents[0].revision,
  });
  await assert.rejects(
    repo.invoke(id, "rollback", { novelId: id, changeId: h }),
    /后来/,
  );
  await start(repo, id, b);
  await repo.invoke(id, "restore", { novelId: id, historyId: h });
  b = (await repo.book(id)).book;
  assert.equal(b.documents[0].content, doc.content);
  assert.equal(b.messages.length, 1);
});
test("CAS rejects stale writes", async () => {
  const { repo, driver, id } = await fixture();
  const { version } = await repo.book(id);
  await repo.invoke(id, "renameNovel", { novelId: id, title: "新标题" });
  await assert.rejects(
    driver.commit({ guard: { id, version }, ops: [] }),
    /版本冲突/,
  );
});
module.exports = { SQLiteDriver, fixture };

test('screen projections exclude manuscript bodies and history snapshots; run details are scoped', async () => {
  const { repo, id, book } = await fixture();
  const mid = await start(repo, id, book);
  await repo.invoke(id, 'saveAssistantStep', id, mid, { text:'完成', calls:[], assistantMessage:{role:'assistant',content:'完成'} }, book.documents);
  const view = await repo.view(id, book.documents[0].id);
  assert.equal(view.documents[1].content, undefined);
  assert.equal(view.agentRuns[0].transcript, undefined);
  assert.equal(view.agentRuns[0].steps, undefined);
  const run = await repo.run(mid);
  assert.equal(run.steps.length, 1);
  assert.equal(run.steps[0].text, '完成');
});

test('ordinary edits do not hydrate old snapshots and pruned histories remove their snapshot rows', async () => {
  const { repo, driver, id, book } = await fixture();
  const doc=book.documents[0];
  const query=driver.query.bind(driver);let snapshotReads=0;
  driver.query=async q=>{if(q.table==='revision_snapshots')snapshotReads++;return query(q);};
  let revision=doc.revision;
  for(let i=0;i<82;i++){
    await repo.invoke(id,'editDocument',{novelId:id,documentId:doc.id,content:'版本 '+i,expectedRevision:revision});
    revision=(await repo.get('documents',doc.id)).revision;
  }
  assert.equal(snapshotReads,0);
  assert.equal((await query({table:'revisions',owner:id})).length,80);
  assert.equal((await query({table:'revision_snapshots',owner:id})).length,80);
});
