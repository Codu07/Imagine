// Browser-only UI preview. It is deliberately unable to persist API keys or call
// commercial models; native SQLite/vault/network must be tested in the APK.
export class PreviewDriver {
  async open() {
    this.db = await new Promise((ok, no) => {
      const r = indexedDB.open("imagine-mobile-preview", 1);
      r.onupgradeneeded = () =>
        r.result.createObjectStore("rows", { keyPath: "key" });
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
  }
  async query(q) {
    const all = await new Promise((ok, no) => {
      const r = this.db.transaction("rows").objectStore("rows").getAll();
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
    let rows = all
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
    return new Promise((ok, no) => {
      const tx = this.db.transaction("rows", "readwrite"),
        store = tx.objectStore("rows");
      tx.oncomplete = () => ok();
      tx.onerror = () => no(tx.error);
      tx.onabort = () => no(tx.error || new Error("数据版本冲突"));
      const apply = (version) => {
        for (const op of ops) {
          const key = op.table + ":" + op.id;
          if (op.delete) store.delete(key);
          else
            store.put({
              ...op,
              key,
              version: op.table === "novels" ? version + 1 : 1,
            });
        }
        if (
          guard &&
          !ops.some((o) => o.table === "novels" && o.id === guard.id)
        ) {
          const r = store.get("novels:" + guard.id);
          r.onsuccess = () => store.put({ ...r.result, version: version + 1 });
        }
      };
      if (guard) {
        const r = store.get("novels:" + guard.id);
        r.onsuccess = () => {
          if ((r.result?.version || 0) !== guard.version) {
            tx.abort();
            return;
          }
          apply(guard.version);
        };
      } else apply(0);
    });
  }
}
