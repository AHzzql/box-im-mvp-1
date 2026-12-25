// 仅在检查栈运行：真实发送接口、事务、同键竞争及会话顺序。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { register, add, sql } from './fixture.mjs';

const [a,b,c] = await Promise.all(['TxA','TxB','TxC'].map(register));
await add(a,b);
await add(a,c);
const { id: groupId } = await a.request('/group/new', { userIds:[b.id,c.id] });
const conv = [a.id,b.id].sort((x,y) => x-y).join('_');
const key = () => randomUUID().replaceAll('-','');
const send = (user, body) => user.request(body.groupId ? '/message/group/send' : '/message/private/send', body);
const text = { recvId:b.id, localId:key(), type:0, content:'今天一起看书' };
const room = { groupId, localId:key(), type:0, content:'下午三点集合', receipt:true, atUserIds:[c.id] };
const events = (ids) => sql(`SELECT COUNT(*) FROM im_message_outbox WHERE conversation_key IN ('P:${conv}','G:${groupId}') AND ${ids}`);
const snapshots = sql(`SELECT JSON_EXTRACT(payload,'$[*].recvId') FROM im_message_outbox WHERE conversation_key='P:${conv}' AND seq_no=1`);
assert.deepEqual(JSON.parse(snapshots),[b.id,a.id]);
assert.equal(events('seq_no=1'), '2');
const check = async (body) => {
  const kind = body.groupId ? 'group' : 'private';
  const replies = await Promise.all(Array.from({ length:12 }, () => send(a, body)));
  const m = replies[0];
  assert.ok(m.id > 0 && m.seqNo === 2);
  for(const row of replies) assert.deepEqual([row.id,row.seqNo,row.localId,row.content],[m.id,2,body.localId,m.content]);
  const filter = `send_id=${a.id} AND local_id='${body.localId}'`;
  assert.equal(sql(`SELECT COUNT(*) FROM im_${kind}_message WHERE ${filter}`),'1');
  assert.equal(sql(`SELECT ${kind}_message_id FROM im_send_request WHERE sender_id=${a.id} AND local_id='${body.localId}'`),String(m.id));
  assert.equal(events(`${kind}_message_id=${m.id}`),'1');
  return m;
};
const original = await check(text);
await check(room);
const conflict = /本地消息id已被其他发送请求使用/;
for(const body of [
  {...text, content:text.content+'！'}, {...text,recvId:c.id}, {...room, localId:text.localId},
  {...room,receipt:false}, {...room,atUserIds:[b.id]}, {...room,type:1,content:'{}'}
]) await assert.rejects(send(a,body),conflict);
await assert.rejects(send(a,{...text,localId:'x'.repeat(33)}), /本地消息id长度/);
await assert.rejects(send(a,{...text,localId:'  '}), /本地消息id不可为空/);
assert.equal(events('seq_no>1'),'2');
console.log('PASS 好友双方地址快照；私群各 12 次并发同键仅一条消息、一个事件；目标、类型、内容、提醒及回执冲突均拒绝');

const imgForm = new FormData(), fileForm = new FormData();
imgForm.set('file', new Blob([readFileSync(new URL('../im-web/public/logo.png', import.meta.url))], {type:'image/png'}), 'logo.png');
const bytes = Buffer.from('idempotency');
fileForm.set('file', new Blob([bytes]), 'notes.txt');
const attachments = {
  1: await a.request('/image/upload?isPermanent=false&thumbSize=20', imgForm),
  2: {url:await a.request('/file/upload',fileForm),size:bytes.length,name:'notes.txt'}
};
for (const target of [{recvId:b.id},{groupId}]) {
  for (const type of [1,2]) {
    const item = {...target,type,localId:key(),content:JSON.stringify(attachments[type])};
    const first = await send(a,item);
    assert.equal((await send(a,{...item,content:JSON.stringify(Object.fromEntries(Object.entries(attachments[type]).reverse()),null,1)})).id,first.id);
    await assert.rejects(send(a,{...item,content:'{"url":"/box-im/other","size":123}'}),conflict);
  }
}
const raceKey = key();
const race = await Promise.allSettled([send(a,{...text,localId:raceKey}),send(a,{...room,localId:raceKey})]);
assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
assert.match(String(race.find(r=>r.status==='rejected').reason), conflict);
const peer = await send(b, {...text,recvId:a.id});
assert.notEqual(peer.id,original.id);
for (const group of [false,true]) {
  const replies = await Promise.all(Array.from({length:16},(_,n) => {
    const sender = n%2 ? a:b;
    const dst = group ? {groupId}:{recvId:sender===a ? b.id:a.id};
    return send(sender, {...dst,localId:key(),type:0,content:'并发发送 '+n});
  }));
  replies.sort((x,y)=>x.id-y.id);
  for(let i=1;i<replies.length;i++) assert.equal(replies[i].seqNo,replies[i-1].seqNo+1);
  const where = group ? 'group_id='+groupId : "conv_key='"+conv+"'";
  const ids = sql(`SELECT seq_no FROM im_${group?'group':'private'}_message WHERE ${where} ORDER BY id`).split('\n');
  assert.deepEqual(ids.map(Number),ids.map((_,i)=>i+1));
}
console.log('PASS 图片、文件键顺序归一；私群跨入口竞争一胜一拒；不同发送者标识隔离；私群各 16 条双向并发会话主键与序号同序');
const recall = await a.request('/message/private/recall/'+original.id,null,'DELETE');
assert.equal((await send(a,text)).status,2);
await b.request('/message/private/loadOfflineMessage?minId=0');
assert.equal(sql('SELECT status FROM im_private_message WHERE id='+original.id),'2');
assert.equal(events('private_message_id='+recall.id),'1');
assert.equal(sql(`SELECT COUNT(*) FROM im_send_request WHERE sender_id IN (${a.id},${b.id}) AND private_message_id IS NULL AND group_message_id IS NULL`),'0');
for(let n=0;n<50 && events('pending=1')!=='0';n++) await wait(120);
assert.equal(events('pending=1'),'0');
assert.equal(events('attempts<>1'),'0');
console.log('PASS 撤回后重试取回原消息当前状态；离线补拉不覆盖撤回；发件箱全量处理，无悬空请求');

const rollbackKey=key();
const before=events('1');
sql(`START TRANSACTION;
INSERT INTO im_send_request(sender_id,local_id,request_hash) VALUES(${a.id},'${rollbackKey}',UNHEX(SHA2('test',256)));
INSERT INTO im_private_message(conv_key,seq_no,send_id,recv_id,local_id,type,status)
VALUES ('${conv}',99999,${a.id},${b.id},'${rollbackKey}',0,0);
SET @m=LAST_INSERT_ID();
UPDATE im_send_request SET private_message_id=@m WHERE sender_id=${a.id} AND local_id='${rollbackKey}';
INSERT INTO im_message_outbox(event_id,conversation_key,seq_no,private_message_id,payload)
VALUES (UUID(),'P:${conv}',99999,@m,JSON_ARRAY());
ROLLBACK;`);
assert.equal(events('1'),before);
assert.equal(sql(`SELECT COUNT(*) FROM im_send_request WHERE local_id='${rollbackKey}'; SELECT COUNT(*) FROM im_private_message WHERE local_id='${rollbackKey}'`),'0\n0');
console.log('PASS 独立数据库显式回滚：请求、消息、发件箱均无残留');
