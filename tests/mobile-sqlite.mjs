// Node 24：真实 SQLite 运行原版 APP-PLUS 建表、收发、分页 SQL。仅替代原生容器桥接，不模拟真机。
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { runInNewContext } from 'node:vm';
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
  // 调用手机 store 的真实收消息方法。只在内存库拒绝一条写入，核对同一事务的回滚和重试。
  const store = readFileSync(new URL('../im-uniapp/store/chatStore.js', import.meta.url), 'utf8');
  const insert = store.slice(store.indexOf('async insertMessage('), store.indexOf('async resetMessages(')) +
    store.slice(store.indexOf('filterInvalidMessage(convKey, localMessages) {'),store.indexOf('appendTimeTipMessage(convKey, localMessages) {'));
  const conv = { key: '1-7', maxMessageId: 1002, maxSeqNo: 1002, lastContent: '原消息', unreadCount: 0 };
  await db.saveConversation(conv);
  const queue = store.slice(store.indexOf('const localWrites ='), store.indexOf('export default defineStore('));
  const chat = runInNewContext(queue + '({ conversationMap, isActive: () => true, messages: [], isInBottom: true, ' + insert + '})', {
    conversationMap: new Map([[conv.key, conv]]), getDB: () => db, toRaw: c => c,
    messageUtil: { previewContent: m => m.content }, nextSnowflakeId: () => 'tip',
    MESSAGE_STATUS: { READED: 3, RECALL: 2 }, MESSAGE_TYPE: { TIP_TIME: 20, TIP_TEXT: 21 }
  });
  const incoming = { ...rows[0], id: 1003, seqNo: 1003, localId: 'p1003', content: '新消息', type: 0, status: 0 };
  const sqlite = opened.get(db.dbName);
  sqlite.exec(`CREATE TEMP TRIGGER reject_insert BEFORE INSERT ON messages
    WHEN NEW.localId = 'p1003' BEGIN SELECT RAISE(ABORT, 'reject_p1003'); END;`);
  await assert.rejects(chat.insertMessage(conv.key, { ...incoming }), /reject_p1003/);
  assert.equal(await db.findMessageByLocalId(incoming.localId), undefined);
  assert.equal((await db.findConversationByKey(conv.key)).maxMessageId, 1002);
  assert.deepEqual([conv.maxMessageId, conv.maxSeqNo, conv.lastContent, conv.unreadCount], [1002, 1002, '原消息', 0]);
  assert.equal(chat.messages.length, 0);
  sqlite.exec('DROP TRIGGER reject_insert');
  await chat.insertMessage(conv.key, { ...incoming });
  assert.equal((await db.findMessageByLocalId(incoming.localId)).content, '新消息');
  const saved = await db.findConversationByKey(conv.key);
  for (const c of [conv, saved]) {
    assert.deepEqual([c.maxMessageId, c.maxSeqNo, c.lastContent, c.unreadCount], [1003, 1003, '新消息', 1]);
  }
  assert.equal(chat.messages.filter(m => m.id === 1003).length, 1);
  console.log('PASS 手机 SQLite：收消息与同步进度同事务回滚，重试只增加一条未读');
  // 消息、会话都使用实际驱动的事务；模拟存储拒绝更新，不能只写入半份状态。
  sqlite.exec(`CREATE TEMP TRIGGER reject_commit BEFORE INSERT ON messages
    WHEN NEW.localId IN ('p1003','sending') BEGIN SELECT RAISE(ABORT, 'reject_commit'); END;`);
  await assert.rejects(chat.deleteMessage(conv.key, incoming), /reject_commit/);
  assert.equal((await db.findConversationByKey(conv.key)).unreadCount, 1);
  assert.equal((await db.findMessageByLocalId(incoming.localId)).content, '新消息');
  assert.ok(chat.messages.some(m => m.id === incoming.id));
  const outgoing = { ...incoming, localId:'sending', selfSend:true, id:0, seqNo:0, content:'待发' };
  chat.messages.push(outgoing);
  const ack = {id:1004, seqNo:1004, localId:'sending'};
  await assert.rejects(chat.updateMessage(conv.key, ack), /reject_commit/);
  assert.equal(outgoing.id, 0);
  assert.equal(conv.maxMessageId, 1003);
  assert.equal((await db.findConversationByKey(conv.key)).maxMessageId, 1003);
  sqlite.exec('DROP TRIGGER reject_commit');
  await chat.deleteMessage(conv.key, incoming);
  const marker = await db.findMessageByLocalId(incoming.localId);
  assert.deepEqual([marker.seqNo, marker.deleted, marker.content],[1003,true,'']);
  assert.equal((await db.findConversationByKey(conv.key)).unreadCount,0);
  await chat.updateMessage(conv.key, ack);
  assert.equal((await db.findMessageByLocalId(outgoing.localId)).seqNo,1004);
  assert.equal((await db.findConversationByKey(conv.key)).maxMessageId,1004);
  console.log('PASS 手机 SQLite：删除占位、摘要、发送确认与游标同步回滚及重试');
  await db.close();
  await db.open(23);
  assert.equal(opened.size, 1);
  assert.deepEqual(await db.loadAllConversations(), []);
  console.log('PASS SQLite 建表、分批写入、重复落库合并、私群隔离、历史分页与关闭后切换账号');
} finally {
  await db.close();
  delete globalThis.plus;
}
