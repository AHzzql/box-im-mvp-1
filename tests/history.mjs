// 仅在独立检查栈串行运行。读取命令计数的差值，不清缓存、不重置统计。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { register, add, send, sql, appendHistory } from './fixture.mjs';

assert.ok(process.argv.includes('--isolated'));
const redis = (...args) => execFileSync('docker', ['exec', 'boxim-mvp-1-check-redis-1', 'redis-cli', ...args],
  { encoding: 'utf8' }).trim();
const reads = () => Number(redis('info', 'commandstats').match(/cmdstat_hgetall:calls=(\d+)/i)?.[1] || 0);
const [a, b, c] = await Promise.all(['Ha', 'Hb', 'Hc'].map(register));
await add(a, b);
const { id: groupId } = await a.request('/group/new', { userIds: [b.id] });
const offline = (user, kind, minId) => user.request('/message/' + kind + '/loadOfflineMessage?minId=' + minId);
const history = (user, kind, scope, filter) => user.request('/message/' + kind + '/history', { ...scope, ...filter });
const plain = await send(a, { groupId }, '普通消息');
const first = await send(a, { groupId, receipt: true }, '回执一');
const last = await send(a, { groupId, receipt: true }, '回执二');
await b.request('/message/group/readed?groupId=' + groupId + '&messageId=' + last.id, null, 'PUT');
const receiptPage = { minSeqNo: first.seqNo, maxSeqNo: last.seqNo };
const start = reads();
const local = await history(a, 'group', { groupId }, { localIds: [plain.localId], seqNos: [last.seqNo] });
assert.deepEqual(local.map(m => m.id), [plain.id]);
assert.equal(reads() - start, 0, '普通页无需读取全群已读位置');
const received = await history(b, 'group', { groupId }, receiptPage);
assert.deepEqual(received.map(m => m.status), [3, 3]);
assert.equal(reads() - start, 0, '收到的回执消息无需读取全群已读位置');
const sent = await history(a, 'group', { groupId }, receiptPage);
assert.deepEqual(sent.map(m => m.readedCount), [1, 1]);
assert.equal(reads() - start, 1, '本人发送的多条回执只读取一次全群已读位置');
console.log('PASS 群历史普通页、他人回执页、本人两条回执页全量读取次数 0 / 0 / 1，已读状态和人数正确');

const direct = await send(a, { recvId: b.id }, '仅自己删除');
for (const [kind, original, chatId, mine, theirs] of [
  ['private', direct, b.id, { friendId: b.id }, { friendId: a.id }],
  ['group', plain, groupId, { groupId }, { groupId }]
]) {
  const base = '/message/' + kind;
  const filter = { seqNos: [original.seqNo] };
  const [initial] = await history(a, kind, mine, filter);
  assert.equal(initial.deleted, false);
  await a.request(base + '/deleteMessage', { chatId, messageIds: [original.id] }, 'DELETE');
  for (const [user, scope, expected] of [[a, mine, true], [b, theirs, false]]) {
    const [item] = await history(user, kind, scope, filter);
    assert.equal(item.deleted, expected);
    const synced = await offline(user, kind, original.id - 1);
    assert.equal(synced.find(m => m.id === original.id).deleted, expected);
  }
  // 同一用户分两次删除，第二批同时包含旧标记和新消息。
  const more = await send(a, kind === 'private' ? { recvId: b.id } : { groupId }, '追加删除');
  await a.request(base + '/deleteMessage', { chatId, messageIds: [original.id, more.id] }, 'DELETE');
  const markers = () => sql(`SELECT message_id,delete_type FROM im_message_deletion
    WHERE user_id=${a.id} AND chat_type=${kind === 'private' ? 1 : 2} AND chat_id=${chatId} ORDER BY message_id`);
  assert.equal(markers(), `${original.id}\t1\n${more.id}\t1`);
  await a.request(base + '/deleteChat', { chatId }, 'DELETE');
  assert.equal(markers(), `${more.id}\t2`);
  const next = await send(b, kind === 'private' ? { recvId: a.id } : { groupId }, '清空会话之后');
  const range = { minSeqNo: original.seqNo, maxSeqNo: next.seqNo };
  assert.deepEqual((await history(a, kind, mine, range)).map(m => m.id), [next.id]);
  assert.deepEqual((await offline(a, kind, 0)).map(m => m.id), [next.id]);
  assert.equal((await history(b, kind, theirs, filter))[0].id, original.id);
  console.log('PASS', kind, '单条和重叠批次删除、清空后新消息、对方可见性在历史与离线查询中一致');
}

// 新导入的会话没有 Redis 末条记录。低频群的第一条早于 a 入群时间。
const pair = [a.id, c.id].sort((x, y) => x - y).join('_');
const coldGroup = Number(sql(`
  START TRANSACTION;
  INSERT INTO im_friend(user_id,friend_id,friend_nick_name,version)
    VALUES (${a.id},${c.id},'丙',1),(${c.id},${a.id},'甲',1);
  INSERT INTO im_group(name,owner_id) VALUES('低频群',${c.id});
  SET @g=LAST_INSERT_ID();
  INSERT INTO im_group_member(group_id,user_id,version,created_time)
    VALUES (@g,${a.id},1,NOW(3)-INTERVAL 1 HOUR),(@g,${c.id},2,NOW(3)-INTERVAL 3 HOUR);
  INSERT INTO im_private_message(local_id,seq_no,send_id,recv_id,conv_key,content,type,status)
    VALUES ('lp1',1,${c.id},${a.id},'${pair}','前条',0,0),('lp2',2,${c.id},${a.id},'${pair}','末条',0,0);
  INSERT INTO im_group_message(local_id,seq_no,send_id,group_id,content,type,send_time)
    VALUES ('lg1',1,${c.id},@g,'入群前',0,NOW(3)-INTERVAL 2 HOUR),
           ('lg2',2,${c.id},@g,'前条',0,NOW(3)),('lg3',3,${c.id},@g,'末条',0,NOW(3));
  COMMIT;
  SELECT @g;`));
assert.ok(Number.isSafeInteger(coldGroup) && coldGroup > 0);
const keys = ['im:message:private:max_id:' + pair, 'im:message:group:max_id:' + coldGroup];
assert.equal(redis('exists', ...keys), '0');
await assert.rejects(history(b, 'group', { groupId: coldGroup }, { seqNos: [3] }), /不在群聊/);
assert.ok(!(await offline(a, 'group', 0)).some(m => m.content === '入群前'));
appendHistory(a, b, groupId);
for (const [kind, hot, cold, prefix] of [
  ['private', { friendId: b.id }, { friendId: c.id }, '私批次'],
  ['group', { groupId }, { groupId: coldGroup }, '群批次']
]) {
  const page = await offline(a, kind, 0);
  assert.equal(page.length, 10001);
  const head = page[0];
  assert.equal(head.content, '末条');
  assert.equal(page[1].content, prefix + '13');
  assert.equal(page.at(-1).content, prefix + '10012');
  assert.equal(new Set(page.map(m => m.id)).size, page.length);
  const earlier = await history(a, kind, cold, { minSeqNo: 1, maxSeqNo: head.seqNo });
  assert.deepEqual(earlier.map(m => m.content), ['前条', '末条']);
  assert.equal(earlier.at(-1).id, head.id);
  const next = await offline(a, kind, head.id);
  assert.equal(next.length, 10000);
  assert.ok(next.every((m, i) => m.id === page[i + 1].id));
  assert.deepEqual(await offline(a, kind, next.at(-1).id), []);
  const minSeqNo = next[0].seqNo;
  const slice = await history(a, kind, hot, { minSeqNo, maxSeqNo: minSeqNo + 119 });
  assert.deepEqual(slice.map(m => m.id), next.slice(0, 100).map(m => m.id));
  console.log('PASS', kind, '冷缓存 10000 + 1，前条按需补取，增量下界排除，末尾空页，历史 100 条序号对齐');
}
assert.equal(redis('exists', ...keys), '0', '离线读不得将旧快照回写成最新值');
