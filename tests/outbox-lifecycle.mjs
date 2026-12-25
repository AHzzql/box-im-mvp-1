// 仅检查栈：状态矩阵用临时表；真实发送只压缩本轮新建的两条快照，结束时原位还原。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { register, add, sql } from './fixture.mjs';

assert.ok(process.argv.includes('--isolated'));
const script = name => readFileSync(new URL('../db/maintenance/' + name + '.sql', import.meta.url), 'utf8');
const pack = script('pack-outbox'), restore = script('restore-outbox');
const preview = script('preview-outbox'), audit = script('audit-requests');
const sample = q => q.replaceAll('im_message_outbox', 'sample_lifecycle');
const window = (first, last) => `SET @outbox_first=${first}, @outbox_last=${last}, @outbox_before=NOW(3)-INTERVAL 1 DAY;\n`;
const state = 'SELECT id,status,attempt_id,attempts,lease_until,updated_at,CAST(payload AS CHAR CHARACTER SET utf8mb4) FROM sample_lifecycle ORDER BY id;';
const output = sql(`
  CREATE TEMPORARY TABLE sample_lifecycle LIKE im_message_outbox;
  INSERT INTO sample_lifecycle(id,event_id,conversation_key,seq_no,group_message_id,status,updated_at,payload,attempt_id,lease_until)
  WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<9)
  SELECT n, UUID(), 'G:1', n, n,
    ELT(n,'READY','CLAIMED','RETRY','DEAD','OFFLINE','PUBLISHED','PUBLISHED','OFFLINE','OFFLINE'),
    IF(n=7,NOW(3),NOW(3)-INTERVAL 2 DAY),
    IF(n=8,JSON_OBJECT(),JSON_OBJECT('正文',REPEAT('聊天记录📁',30),'收件人',JSON_ARRAY(n,2,3))),
    IF(n=2,UUID(),NULL),IF(n=2,NOW(3)+INTERVAL 30 SECOND,NULL)
  FROM ids;
  ${state}
  SELECT 'before';
  ${sample(pack)}
  ${window(1,201)} ${sample(pack)}
  ${window(1,8)} SET @outbox_before=NOW(3)+INTERVAL 1 DAY; ${sample(pack)}
  ${window(1,8)} ${sample(pack)}
  ${sample(pack)}
  SELECT GROUP_CONCAT(id ORDER BY id) FROM sample_lifecycle WHERE packed_payload IS NOT NULL;
  SELECT 'preview';
  ${sample(preview)}
  SELECT 'restore';
  ${sample(restore)}
  ${sample(restore)}
  SELECT 'after';
  ${state}
`).replaceAll('\r','');
const [before, changes, view, undo, after] = output.split(/\n(?:before|preview|restore|after)\n/);
assert.equal(changes, '0\n0\n0\n2\n0\n5,6');
assert.equal(view.split('\n').filter(line => line.includes('PACKED')).length, 2);
assert.equal(undo, '2\n0');
assert.ok(before === after, '快照内容、租约或时间被改动');
console.log('PASS 仅旧的可节省空间的两个终态快照被压缩，重复操作、大小、时间与范围限制、逐字节还原');

const anomalies = sql(`
  CREATE TEMPORARY TABLE sample_requests LIKE im_send_request;
  CREATE TEMPORARY TABLE sample_private LIKE im_private_message;
  CREATE TEMPORARY TABLE sample_events LIKE im_message_outbox;
  INSERT INTO sample_requests(sender_id,local_id,request_hash,private_message_id) VALUES
    (1,'a',REPEAT('1',32),NULL),(1,'b',REPEAT('2',32),2),(1,'c',REPEAT('3',32),3),(1,'d',REPEAT('4',32),4);
  INSERT INTO sample_private(id,local_id,conv_key,seq_no,send_id,recv_id,type,status) VALUES
    (2,'B','1_2',2,1,2,0,0),(3,'c','1_2',3,1,2,0,0),(4,'d','1_2',4,1,2,0,0);
  INSERT INTO sample_events(event_id,conversation_key,seq_no,private_message_id,payload)
    VALUES(UUID(),'P:1_2',9,4,JSON_ARRAY());
  ${audit.replace('im_send_request','sample_requests').replace('im_private_message','sample_private')
     .replace('im_message_outbox op','sample_events op')}
`);
assert.deepEqual(anomalies.split('\n').map(row => row.split('\t').at(-1)),
  ['UNBOUND','MESSAGE_MISMATCH','OUTBOX_MISSING','OUTBOX_MISMATCH']);
console.log('PASS 幂等核对识别未绑定、标识不符、缺投递、会话序号不符，不修补原表');

const [a,b] = await Promise.all(['ArcA','ArcB'].map(register));
await add(a,b);
const { id: groupId } = await a.request('/group/new', { userIds: [b.id] });
for (const [kind, target] of [['private',{ recvId:b.id }], ['group',{ groupId }]]) {
  const body = { ...target, type:0, content:'记录校验📄'.repeat(32), localId:randomUUID().replaceAll('-','') };
  const send = data => a.request('/message/' + kind + '/send', data);
  const msg = await send(body);
  assert.ok(Number.isSafeInteger(msg.id) && msg.id>0);
  const filter = `${kind}_message_id=${msg.id}`;
  const details = () => sql(`SELECT id,event_id,conversation_key,seq_no,status,attempts,created_at,updated_at
    FROM im_message_outbox WHERE ${filter} AND pending=0;`);
  let meta;
  for (let n=0; n<30 && !(meta=details()); n++) await wait(250);
  assert.ok(meta && !meta.includes('\n'));
  const id = Number(meta.split('\t')[0]);
  assert.ok(Number.isSafeInteger(id) && id>0);
  const scope = `SET @outbox_first=${id},@outbox_last=${id},@outbox_before=NOW(3);\n`;
  const snapshot = () => sql('SELECT payload FROM im_message_outbox WHERE ' + filter);
  const original = snapshot();
  assert.ok(original.includes(body.localId));
  try {
    assert.equal(sql(scope + pack), '1');
    assert.equal(sql(scope + pack), '0');
    assert.equal(snapshot(), 'NULL');
    assert.equal((await send(body)).id, msg.id);
    await assert.rejects(send({...body, content:'不同内容'}), /本地消息id已被其他发送请求使用/);
    assert.equal(details(), meta);
    assert.equal(sql(`SELECT COUNT(*) FROM im_${kind}_message WHERE send_id=${a.id} AND local_id='${body.localId}';`), '1');
  } finally {
    sql(scope + restore);
  }
  assert.ok(snapshot() === original);
  assert.equal(details(), meta);
  assert.equal((await send(body)).id, msg.id);
  console.log('PASS', kind, '终态快照压缩和还原不触发重投，同键重试取原消息、冲突拒绝');
}

// 在临时副本测真实快照字节数，包含成员列表和媒体消息，不把压缩效果当作表空间缩减。
const stats = sql(`
  CREATE TEMPORARY TABLE sample_lifecycle LIKE im_message_outbox;
  INSERT INTO sample_lifecycle(id,event_id,conversation_key,seq_no,private_message_id,group_message_id,payload,status,updated_at)
    SELECT ROW_NUMBER() OVER(ORDER BY id),event_id,conversation_key,seq_no,private_message_id,group_message_id,payload,status,updated_at
    FROM im_message_outbox WHERE pending=0 AND payload IS NOT NULL ORDER BY id LIMIT 200;
  SELECT COUNT(*),COALESCE(SUM(JSON_STORAGE_SIZE(payload)),0) FROM sample_lifecycle;
  SET @outbox_first=1, @outbox_last=200, @outbox_before=NOW(3);
  ${sample(pack)}
  SELECT COALESCE(SUM(COALESCE(JSON_STORAGE_SIZE(payload),OCTET_LENGTH(packed_payload))),0) FROM sample_lifecycle;
  ${sample(restore)}
  SELECT COUNT(*) FROM sample_lifecycle s JOIN im_message_outbox o ON o.event_id=s.event_id
    WHERE CAST(o.payload AS BINARY)=CAST(s.payload AS BINARY) AND s.updated_at=o.updated_at;
`).split(/\s+/).map(Number);
const [count, raw, packed, bytes, restored, same] = stats;
assert.ok(count > 0 && count <= 200 && packed > 0 && raw - bytes >= packed * 64);
assert.equal(packed, restored);
assert.equal(count, same);
console.log('PASS 终态快照副本', count, '条，其中压缩', packed, '条，快照字节', raw, '→', bytes, '还原后原文、时间均相同');

// 按复合主键连续翻页，验证没有重叠、遗漏；用十六进制传递游标，避免嵌入业务原文。
const total = Number(sql('SELECT COUNT(*) FROM im_send_request;'));
const seen = new Set();
let cursor = '';
while (true) {
  const page = sql(cursor + audit.replace('SELECT r.sender_id, r.local_id,','SELECT r.sender_id, HEX(r.local_id),'));
  if (!page) break;
  const rows = page.split('\n').map(line => line.split('\t'));
  assert.ok(rows.length <= 200);
  for (const [sender, key, , result] of rows) {
    assert.equal(result, 'OK');
    assert.ok(!seen.has(sender + ':' + key));
    seen.add(sender + ':' + key);
  }
  const [sender, key] = rows.at(-1);
  assert.match(sender, /^\d+$/);
  assert.match(key, /^[A-F0-9]+$/);
  cursor = `SET @after_sender=${sender},@after_local=CONVERT(UNHEX('${key}') USING utf8mb4);\n`;
}
assert.equal(seen.size, total);
console.log('PASS 幂等键逐页核对', total, '条，均关联原消息和对应发件箱事件');
