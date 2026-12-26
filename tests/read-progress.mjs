// 仅向独立检查栈创建的会话写入。用真实双端连接核对自己与对方收到的两种回执。
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import { register, add, send, sql } from './fixture.mjs';
import { listen, sockets } from './broker.mjs';

assert.ok(process.argv.includes('--isolated'));
const [a,b,c] = await Promise.all(['Ra','Rb','Rc'].map(register));
await add(a,b);
await add(a,c);
const read = (reader, from, id) => reader.request('/message/private/readed?friendId=' + from.id +
  (id == null ? '' : '&messageId=' + id), null, 'PUT');
const readGroup = (reader, groupId, id) => reader.request('/message/group/readed?groupId=' + groupId + '&messageId=' + id, null, 'PUT');
const who = (user, groupId, messageId) => user.request('/message/group/findReadedUsers?groupId=' + groupId + '&messageId=' + messageId);
const positions = (user, friendIds, groupIds) => user.request('/message/read/positions', {friendIds,groupIds});
const state = id => Number(sql('SELECT status FROM im_private_message WHERE id=' + id));
const redis = (...args) => execFileSync('docker',['exec','boxim-mvp-1-check-redis-1','redis-cli',...args],{encoding:'utf8'}).trim();
const maxRead = () => a.request('/message/private/maxReadedId?friendId=' + b.id);
const sent = [], own = [];
async function eventually(check, name) {
  for (let n=0; n<80 && !check(); n++) await wait(100);
  assert.ok(check(), name);
}
try {
  await Promise.all([listen(a,1,f=>sent.push(f)),listen(b,1,f=>own.push(f))]);
  const first = await send(a,{recvId:b.id},'首条');
  const other = await send(a,{recvId:c.id},'其他会话');
  const reply = await send(b,{recvId:a.id},'反向消息');
  const later = await send(a,{recvId:b.id},'不在本次确认范围');
  await assert.rejects(read(b,a,other.id), /不属于当前私聊/);
  await read(b,a,first.id);
  assert.equal(state(first.id),3);
  assert.ok([0,1].includes(state(later.id)));
  assert.ok([0,1].includes(state(reply.id)));
  assert.equal(await maxRead(),first.id);
  await eventually(()=>own.some(f=>f.cmd===3 && f.data.type===11 && f.data.id===first.id && f.data.seqNo===first.seqNo),'本人已读边界');
  await eventually(()=>sent.some(f=>f.cmd===3 && f.data.type===12 && JSON.parse(f.data.content).id===first.id),'对方私聊回执');
  await read(b,a,reply.id);
  assert.equal(state(reply.id)===3,false);
  assert.equal(state(later.id)===3,false);
  await Promise.all([first,later,reply,later].map(m=>read(b,a,m.id)));
  assert.equal(await maxRead(),later.id);
  assert.equal(state(later.id),3);
  assert.deepEqual((await positions(b,[a.id,c.id],[])).friends,{[a.id]:later.id});
  assert.equal((await positions(a,[b.id],[])).friends[b.id],undefined);
  const key = 'im:readed:private:position:'+a.id+':'+b.id;
  assert.equal(redis('GET',key), String(later.id));
  // 仅移除本测试新建的这一个缓存键，验证私聊冷查和批量查询一致。
  assert.equal(redis('DEL',key),'1');
  assert.equal(await maxRead(),later.id);
  assert.equal((await positions(b,[a.id],[])).friends[a.id],later.id);
  const revoked = await send(a,{recvId:b.id},'将撤回');
  await a.request('/message/private/recall/'+revoked.id,null,'DELETE');
  await read(b,a);
  assert.equal(state(revoked.id),2);
  assert.ok(await maxRead() > later.id);
  console.log('PASS 私聊双向边界、旧/重复/并发上报、双端通知、缓存冷查、无参数兼容和撤回保护');

  const {id:groupId} = await a.request('/group/new',{userIds:[b.id]});
  const {id:otherId} = await b.request('/group/new',{userIds:[a.id]});
  assert.deepEqual(await positions(c,[],[groupId]),{friends:{},groups:{}});
  const early = await send(a,{groupId,receipt:true},'入群前回执');
  const foreign = await send(a,{groupId:otherId,receipt:true},'其他群');
  await assert.rejects(readGroup(c,groupId,early.id), /不在群聊/);
  await assert.rejects(who(c,groupId,early.id), /不在群聊/);
  await assert.rejects(readGroup(b,groupId,foreign.id), /可见范围/);
  await assert.rejects(who(b,groupId,foreign.id), /可见范围/);
  await a.request('/group/invite',{groupId,friendIds:[c.id]});
  const joined = (await a.request('/group/members/'+groupId)).find(member=>member.userId===c.id);
  assert.ok(Number(joined.createdTime)>Number(early.sendTime),'成员列表携带与后端相同的入群边界');
  await assert.rejects(readGroup(c,groupId,early.id), /可见范围/);
  await assert.rejects(who(c,groupId,early.id), /可见范围/);
  const messages = [];
  for (let n=0; n<13; n++) messages.push(await send(a,{groupId,receipt:true},'批次'+n));
  const end = messages.at(-1);
  const next = await send(a,{groupId,receipt:true},'下一次才读');
  const canceled = await send(a,{groupId,receipt:true},'撤回的群回执');
  await a.request('/message/group/recall/'+canceled.id,null,'DELETE');
  await Promise.all([readGroup(b,groupId,end.id),readGroup(c,groupId,end.id),
    readGroup(b,groupId,messages[1].id),readGroup(b,groupId,end.id)]);
  const active = [early,...messages].map(m=>m.id);
  assert.equal(sql('SELECT count(*) FROM im_group_message WHERE receipt_ok=1 AND id IN ('+active+')'),'14');
  assert.equal(sql('SELECT receipt_ok FROM im_group_message WHERE id='+next.id),'0');
  assert.deepEqual(await who(a,groupId,early.id),[b.id]);
  assert.deepEqual((await who(a,groupId,end.id)).sort((x,y)=>x-y),[b.id,c.id].sort((x,y)=>x-y));
  const page = await a.request('/message/group/history',{groupId,minSeqNo:early.seqNo,maxSeqNo:next.seqNo});
  const stats = page.filter(m=>active.includes(m.id));
  assert.equal(stats.length,14);
  assert.ok(stats.every(m=>m.receiptOk && m.readedCount===(m.id===early.id?1:2)));
  await eventually(()=>own.some(f=>f.cmd===4 && f.data.type===11 && f.data.id===end.id && f.data.seqNo===end.seqNo),'本人群已读边界');
  await eventually(()=>messages.every(m=>sent.some(f=>f.cmd===4 && f.data.type===12 && f.data.id===m.id &&
    f.data.localId===m.localId && f.data.readedCount===2 && f.data.receiptOk)), '回执跨第十条推送');
  assert.deepEqual((await positions(c,[],[groupId,otherId])).groups,{[groupId]:end.id});
  const mixed = await positions(b,[a.id,c.id],[groupId,otherId]);
  assert.equal(mixed.groups[groupId],end.id);
  assert.equal(mixed.friends[a.id],await maxRead());
  assert.equal(mixed.friends[c.id],undefined);
  assert.equal(mixed.groups[otherId],undefined);
  await readGroup(b,groupId,canceled.id);
  await readGroup(c,groupId,canceled.id);
  await assert.rejects(who(a,groupId,canceled.id),/已撤回/);
  assert.equal(sql('SELECT receipt_ok FROM im_group_message WHERE id='+canceled.id),'0');
  assert.equal(sql('SELECT receipt_ok FROM im_group_message WHERE id='+next.id),'1');
  console.log('PASS 群聊成员与归属、入群边界、14 条回执、实时人数与历史、并发推进、旧上报与撤回保护');
} finally {
  sockets.forEach(ws=>ws.close());
}
