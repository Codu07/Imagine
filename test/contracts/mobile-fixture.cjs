"use strict";
const { DatabaseSync } = require("node:sqlite");
const { Repository } = require("../../src/shared/repository.cjs");
class SQLiteDriver {
  constructor() {
    this.db = new DatabaseSync(":memory:");
    this.db.exec(
      "CREATE TABLE rows (key TEXT PRIMARY KEY, json TEXT NOT NULL)",
    );
    this.fail = false;
  }
  async open() {}
  async query(q) {
    let rows = this.db
      .prepare("SELECT json FROM rows")
      .all()
      .map((r) => JSON.parse(r.json))
      .filter(
        (r) =>
          r.table === q.table &&
          (q.status === undefined || r.value.status === q.status) &&
          (q.prefix === undefined || r.id.startsWith(q.prefix)) &&
          (q.id === undefined || r.id === q.id) &&
          (q.owner === undefined || r.owner === q.owner) &&
          (q.before === undefined || r.position < q.before) &&
          (q.sessionId === undefined || r.value.sessionId === q.sessionId),
      )
      .sort((a, b) => a.position - b.position);
    if (q.descending) rows.reverse();
    rows = q.limit ? rows.slice(0, q.limit) : rows;
    return rows.map((r) => {
      const value = { ...r.value };
      if (q.omit?.includes("content"))
        value.contentLength = value.content?.length || 0;
      for (const key of q.omit || []) {
        if (key.includes(".")) { const [parent, field] = key.split("."); if (value[parent]) { value[parent] = { ...value[parent] }; delete value[parent][field]; } }
        else delete value[key];
      }
      return { ...r, value };
    });
  }
  async commit({ guard, ops }) {
    this.db.exec("BEGIN");
    try {
      const previous = guard
        ? (await this.query({ table: "novels", id: guard.id }))[0]
        : null;
      const version = previous?.version || 0;
      if (guard && version !== guard.version) throw new Error("数据版本冲突");
      let writes = 0;
      for (const op of ops) {
        const key = op.table + ":" + op.id;
        if (op.delete) this.db.prepare("DELETE FROM rows WHERE key=?").run(key);
        else
          this.db.prepare("INSERT OR REPLACE INTO rows VALUES(?,?)").run(
            key,
            JSON.stringify({
              ...op,
              version: op.table === "novels" ? version + 1 : 1,
            }),
          );
        if (this.fail && ++writes === 2) throw new Error("磁盘满");
      }
      if (guard && !ops.some((o) => o.table === "novels" && o.id === guard.id))
        this.db
          .prepare("UPDATE rows SET json=? WHERE key=?")
          .run(
            JSON.stringify({ ...previous, version: version + 1 }),
            "novels:" + guard.id,
          );
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
}
async function fixture() {
  const driver = new SQLiteDriver(),
    repo = new Repository(driver);
  await repo.open();
  const id = await repo.create({ title: "测试作品" });
  const { book } = await repo.book(id);
  return { repo, driver, id, book };
}
async function start(repo, id, book) {
  let messageId;
  await repo.mutate(id, (s) => {
    messageId = s.startMessage({
      novelId: id,
      sessionId: book.activeSessionId,
      text: "写作",
      runId: "run",
    });
    s.initRun(id, messageId, "openai", []);
  });
  return messageId;
}

module.exports = { SQLiteDriver, fixture, start };
