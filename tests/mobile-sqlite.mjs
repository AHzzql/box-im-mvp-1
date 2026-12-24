// Node 24：真实 SQLite 运行原版 APP-PLUS 建表、收发、分页 SQL。仅替代原生容器桥接，不模拟真机。
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
const driver = new URL('../im-uniapp/db/sqliteDriver.js', import.meta.url);
registerHooks({
  load(url, ctx, next) {
    if (url !== driver.href) return next(url, ctx);
    const source = readFileSync(driver, 'utf8').split('// #ifdef APP-HARMONY')[0];
    return { format: 'module', source, shortCircuit: true };
  }
});
const opened = new Map();
globalThis.plus = {
  sqlite: {
    isOpenDatabase: ({ name }) => opened.has(name),
    openDatabase({ name, success }) {
      opened.set(name, new DatabaseSync(':memory:'));
      success();
    },
    closeDatabase({ name, success }) {
      opened.get(name).close();
      opened.delete(name);
      success();
    },
    executeSql({ name, sql, success, fail }) {
      try {
        opened.get(name).exec(sql);
        success();
      } catch (e) {
        fail(e);
      }
    },
    selectSql({ name, sql, success, fail }) {
      try {
        success(opened.get(name).prepare(sql).all());
      } catch (e) {
        fail(e);
      }
    }
  }
};
const { default: MobileDb } = await import('../im-uniapp/db/sqliteDb.js');
const db = new MobileDb();
try {
  await db.open(22);
  const rows = Array.from({ length: 1002 }, (_, i) => ({
    id: i + 1,
    seqNo: i + 1,
    convKey: '1-7',
    localId: 'p' + (i + 1),
    sendTime: Date.now(),
    content: "it's a test"
  }));
  const group = { ...rows[0], convKey: '2-7', localId: 'g1' };
  await db.saveConversationAndMessage([{ key: '1-7' }], rows);
  await db.saveConversationAndMessage([{ key: '2-7' }], [group]);
  await db.saveConversationAndMessage([{ key: '1-7' }], [rows[0]]);
  assert.equal((await db.findPageMessage('1-7', 1, 2000)).length, 1002);
  assert.deepEqual(await db.findPageMessage('1-7', 973, 1002), rows.slice(-30));
  assert.deepEqual(await db.findPageMessage('2-7', 1, 20), [group]);
  await db.close();
  await db.open(23);
  assert.equal(opened.size, 1);
  assert.deepEqual(await db.loadAllConversations(), []);
  console.log('PASS SQLite 建表、分批写入、重复落库合并、私群隔离、历史分页与关闭后切换账号');
} finally {
  await db.close();
  delete globalThis.plus;
}
