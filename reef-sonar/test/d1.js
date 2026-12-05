// A small stand-in for Cloudflare D1 on top of Node's built-in SQLite, for tests.
import { DatabaseSync } from "node:sqlite";
export function d1() {
  const db = new DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({
    sql, args,
    bind: (...a) => stmt(sql, a),
    async run() { db.prepare(sql).run(...args); return { success: true }; },
    async first() { return db.prepare(sql).get(...args) ?? null; },
    async all() { return { results: db.prepare(sql).all(...args) }; },
    _exec() { return /^\s*(SELECT|WITH)/i.test(sql) ? { results: db.prepare(sql).all(...args) } : (db.prepare(sql).run(...args), { results: [] }); },
  });
  return { raw: db, prepare: (sql) => stmt(sql), async batch(list) { return list.map((s) => s._exec()); } };
}
