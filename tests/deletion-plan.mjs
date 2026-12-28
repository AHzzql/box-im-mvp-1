// 用同一份迁移脚本和同一连接上的临时表对照，业务表只读。返回集合不能因索引改变。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { sql } from './mysql.mjs';

const change = execFileSync('git', ['show', '5d384533:db/06-deletion-lookup.sql'], { encoding: 'utf8' })
  .replace('ALTER TABLE im_message_deletion','ALTER TABLE sample_deletions');
assert.match(change, /ALTER TABLE sample_deletions\b/);
assert.doesNotMatch(change, /\bim_message_deletion\b/, '对照迁移只允许指向临时表');
const queries = [
  ['私聊历史', 'SELECT * FROM sample_deletions WHERE user_id=1 AND chat_type=1 AND chat_id=2 AND delete_time>=@since'],
  ['群聊历史', 'SELECT * FROM sample_deletions WHERE user_id=1 AND chat_type=2 AND chat_id=2 AND delete_time>=@since'],
  ['离线删除记录', 'SELECT * FROM sample_deletions WHERE user_id=1 AND chat_type=2 AND delete_time>=@since'],
  ['按消息去重', 'SELECT message_id FROM sample_deletions WHERE user_id=1 AND chat_type=1 AND chat_id=2 AND message_id IN (2,102)']
];
const run=queries.map(([,q])=>'SELECT "case"; EXPLAIN ANALYZE '+q+'; SELECT "rows"; '+q+';').join('\n');
const idx=sql("SELECT GROUP_CONCAT(DISTINCT index_name ORDER BY index_name) FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='im_message_deletion' AND index_name<>'PRIMARY'");
assert.ok(['idx_user_id','idx_deletion_chat'].includes(idx));
const output=sql(`
CREATE TEMPORARY TABLE sample_deletions LIKE im_message_deletion;
${idx==='idx_user_id'?'':'ALTER TABLE sample_deletions DROP INDEX idx_deletion_chat, ADD INDEX idx_user_id(user_id);'}
SET @since=NOW()-INTERVAL 60 DAY;
INSERT INTO sample_deletions (user_id,chat_type,chat_id,message_id,delete_type,delete_time)
WITH RECURSIVE d(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM d WHERE n<99)
SELECT x.n DIV 10 + 1,1+(y.n%2),1+y.n DIV 2,x.n*100+y.n,1,NOW() FROM d x CROSS JOIN d y;
${run}
SELECT 'after';
${change}
${run}`);
const [before,after]=output.replaceAll('\r','').split('after\n').map(part=>part.split('case\n').slice(1).map(test=>{
  const [plan,data]=test.split('\nrows\n');
  const access=plan.split('\n').find(line=>line.includes('using idx_') || line.includes('Table scan'));
  assert.ok(access,plan);
  return {rows:Number(access.match(/actual time=.*?rows=(\d+)/)[1]),data:data.trim().split('\n').sort(),plan};
}));
assert.equal(before.length,queries.length);
assert.equal(after.length,queries.length);
for(const [i,[name]] of queries.entries()){
  const a=before[i], b=after[i];
  assert.deepEqual(a.data,b.data,name);
  assert.ok(b.data.length>0 && b.rows<=a.rows,b.plan);
  if (i!==2) assert.ok(b.rows<a.rows && b.plan.includes('idx_deletion_chat'),b.plan);
  console.log('PASS',name,'访问行数',a.rows,'→',b.rows,'返回',b.data.length,'行内容一致');
}
