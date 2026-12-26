// 在本分支的独立 MySQL 上执行。各连接以事务构造自身样本，不提交；自增主键允许留空号。
import assert from 'node:assert/strict';
import { sql, suffix } from './mysql.mjs';

const metadata = (table, where) => sql('SELECT COUNT(*) FROM information_schema.' + table + ' WHERE TABLE_SCHEMA=DATABASE() AND ' + where);
assert.equal(metadata('tables', "table_type='BASE TABLE'"), '12');
assert.equal(metadata('table_constraints', "constraint_type='FOREIGN KEY'"), '18');
assert.equal(metadata('columns', "table_name='im_group_member' AND column_name='created_time' AND datetime_precision=3"), '1');
for (const [table, index, columns] of [
  ['im_file_info', 'idx_file_expiry', 'is_permanent,lifecycle,upload_time,id'],
  ['im_file_upload', 'PRIMARY', 'file_id,user_id'],
  ['im_private_message', 'idx_private_read', 'send_id,recv_id,status,id'],
  ['im_group_message', 'idx_group_receipt', 'group_id,receipt,id'],
  ['im_private_message', 'idx_private_file', 'file_id,send_time'],
  ['im_group_message', 'idx_group_file', 'file_id,send_time'],
  ['im_message_outbox', 'idx_outbox_due', 'claimable,next_retry_time,id'],
  ['im_message_outbox', 'idx_outbox_lease', 'status,lease_until,id'],
  ['im_message_outbox', 'idx_outbox_head', 'conversation_key,pending,seq_no'],
  ['im_send_request', 'PRIMARY', 'sender_id,local_id'],
  ['im_message_deletion', 'idx_deletion_chat', 'user_id,chat_type,chat_id,message_id'],
  ['im_group_member', 'idx_group_version', 'group_id,version'],
  ['im_group_member', 'idx_user_version', 'user_id,version'],
  ['im_friend', 'idx_friend_version', 'user_id,version']
]) {
  assert.equal(
    sql(`SELECT GROUP_CONCAT(column_name ORDER BY seq_in_index) FROM information_schema.statistics
    WHERE table_schema=DATABASE() AND table_name='${table}' AND index_name='${index}'`),
    columns
  );
}
const tx = `
 START TRANSACTION;
 INSERT INTO im_user(user_name,nick_name,password) VALUES ('c1${suffix}','甲','-');
 SET @a=LAST_INSERT_ID();
 INSERT INTO im_user(user_name,nick_name,password) VALUES ('c2${suffix}','乙','-');
 SET @b=LAST_INSERT_ID();
 INSERT INTO im_friend(user_id,friend_id,friend_nick_name) VALUES(@a,@b,'乙'),(@b,@a,'甲');
 INSERT INTO im_group(name,owner_id) VALUES ('测试群',@a);
 SET @g=LAST_INSERT_ID();
 INSERT INTO im_group_member(group_id,user_id,version) VALUES(@g,@a,1),(@g,@b,2);
 SET @conversation=CONCAT(@a,'_',@b);
 INSERT INTO im_private_message(conv_key,seq_no,send_id,recv_id,type,status) VALUES(@conversation,1,@a,@b,0,0);
 SET @pm=LAST_INSERT_ID();
 INSERT INTO im_group_message(group_id,seq_no,send_id,type) VALUES(@g,1,@a,0),(@g,2,0,21);
 SET @gm=LAST_INSERT_ID();
 INSERT INTO im_file_info(file_name,file_path,file_size,file_type,md5) VALUES('test','/check/${suffix}',1,0,'sample');
 SET @file=LAST_INSERT_ID();
`;
assert.equal(sql(tx + 'SELECT COUNT(*) FROM im_group_message WHERE group_id=@g; ROLLBACK;'), '2');
const checks = [
  ['上传者不存在',1452,"INSERT INTO im_file_upload(file_id,user_id) VALUES(@file,-1)"],
  ['头像文件不存在',1452,"UPDATE im_user SET avatar_file_id=-1 WHERE id=@a"],
  ['文本不能绑定文件',3819,"UPDATE im_private_message SET file_id=@file WHERE id=@pm"],
  ['文件必须存在',1452,"UPDATE im_group_message SET type=2,file_id=-1 WHERE id=@gm"],
  ['已关联消息禁止删文件',1451,"UPDATE im_private_message SET type=2,file_id=@file WHERE id=@pm; DELETE FROM im_file_info WHERE id=@file"],
  ['同发送者重复标识', 1062, "INSERT INTO im_send_request(sender_id,local_id,request_hash) VALUES(@a,'same',UNHEX(SHA2('a',256))),(@a,'same',UNHEX(SHA2('b',256)))"],
  ['请求不能同时绑定私群消息', 3819, "INSERT INTO im_send_request(sender_id,local_id,request_hash,private_message_id,group_message_id) VALUES(@a,'both',UNHEX(SHA2('a',256)),@pm,@gm)"],
  ['投递事件必须有消息', 3819, "INSERT INTO im_message_outbox(event_id,conversation_key,seq_no,payload) VALUES(UUID(),CONCAT('G:',@g),1,JSON_OBJECT())"],
  ['投递引用不存在', 1452, "INSERT INTO im_message_outbox(event_id,conversation_key,seq_no,payload,group_message_id) VALUES(UUID(),CONCAT('G:',@g),1,JSON_OBJECT(),-1)"],
  ['领取必须有租约', 3819, "INSERT INTO im_message_outbox(event_id,conversation_key,seq_no,payload,group_message_id,status) VALUES(UUID(),CONCAT('G:',@g),1,JSON_OBJECT(),@gm,'CLAIMED')"],
  ['非终态必须保留原始快照', 3819, "INSERT INTO im_message_outbox(event_id,conversation_key,seq_no,group_message_id,packed_payload,status) VALUES(UUID(),CONCAT('G:',@g),1,@gm,COMPRESS('{}'),'DEAD')"],
  ['已完成也不能丢失快照', 3819, "INSERT INTO im_message_outbox(event_id,conversation_key,seq_no,group_message_id,status) VALUES(UUID(),CONCAT('G:',@g),1,@gm,'PUBLISHED')"],
  ['重复成员', 1062, 'INSERT INTO im_group_member(group_id,user_id) VALUES(@g,@b)'],
  ['反向私聊重复序号', 1062, 'INSERT INTO im_private_message(conv_key,seq_no,send_id,recv_id,type,status) VALUES(@conversation,1,@b,@a,0,0)'],
  ['群内重复序号', 1062, 'INSERT INTO im_group_message(group_id,seq_no,send_id,type) VALUES(@g,2,@b,0)'],
  ['好友关系不存在', 1452, 'INSERT INTO im_private_message(conv_key,seq_no,send_id,recv_id,type,status) VALUES(@conversation,2,@a,-1,0,0)'],
  ['群不存在', 1452, 'INSERT INTO im_group_message(group_id,seq_no,send_id,type) VALUES(-1,1,@a,0)'],
  ['限制删除', 1451, 'DELETE FROM im_friend WHERE user_id=@a AND friend_id=@b']
];
for (const [label, errno, statement] of checks) {
  assert.throws(
    () => sql(tx + statement + '; ROLLBACK;'),
    (e) => String(e.stderr).includes('ERROR ' + errno + ' '),
    label
  );
}
assert.equal(sql(`SELECT COUNT(*) FROM im_user WHERE user_name IN ('c1${suffix}','c2${suffix}')`), '0');
console.log('PASS 原九表、两张投递表、上传授权表及十八个外键、毫秒精度、增量索引、系统通知；' + checks.map((item) => item[0]).join('、') + '和事务回滚');
