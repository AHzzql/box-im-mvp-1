// 自连接和双连接须共用真实 InnoDB 表。仅在检查库建随机命名的副本，不向投递队列插入任务。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { sql, openSql, suffix } from './mysql.mjs';

const file = 'im-platform/src/main/java/com/bx/implatform/delivery/OutboxStore.java';
const table = 'sample_outbox_' + suffix;
const scoped = s => s.replaceAll('im_message_outbox', table);
const claim = s => scoped(s.match(/SELECT o\.id,[\s\S]*?FOR UPDATE SKIP LOCKED/)[0]).replace(/\s+/g, ' ');
const previous = claim(execFileSync('git', ['show', '1f97f6f5:' + file], { encoding: 'utf8' }));
const current = claim(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
assert.equal(current.replace('o.claimable=1', "o.status IN ('READY','RETRY')"), previous);
const migration = scoped(execFileSync('git', ['show', '5d384533:db/07-outbox-due.sql'], { encoding: 'utf8' }));
assert.ok(migration.includes('ALTER TABLE ' + table));
const isolation = 'SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED; ';
const pick = q => Number(sql(isolation + 'START TRANSACTION; ' + q + '; ROLLBACK;').split('\t')[0]);
function measure(q) {
  const plan = sql(isolation + 'EXPLAIN ANALYZE ' + q);
  // 两种旧索引均以状态开头，等价代价时优化器也可选租约索引。新方案必须直接走可领取时间序。
  const scan = plan.split('\n').find(s => s.includes('scan on o using idx_outbox_'));
  assert.ok(scan, plan);
  if (q === current) assert.ok(scan.includes('idx_outbox_due'), plan);
  return { rows: Number(scan.match(/actual time=.*?rows=(\d+)/)[1]), sort: plan.includes('Sort: o.next_retry_time') };
}

async function checkLocks() {
  const first = openSql();
  const closed = once(first, 'close');
  const lines = createInterface({ input: first.stdout });
  try {
    const response = once(lines, 'line', { signal: AbortSignal.timeout(10000) });
    first.stdin.write(isolation + 'START TRANSACTION; ' + current + ';\n');
    assert.equal(Number((await response)[0].split('\t')[0]), 38004);
    assert.equal(pick(current), 38005);
  } finally {
    first.stdin.end('ROLLBACK;\n');
    assert.equal((await closed)[0], 0);
    lines.close();
  }
  assert.equal(pick(current), 38004);
  console.log('PASS 前序隔离、在途、退避均阻塞本会话；双连接跳过锁定队首，回滚后仍可领取');
}

sql('CREATE TABLE ' + table + ' LIKE im_message_outbox;');
try {
  if (sql("SHOW COLUMNS FROM " + table + " LIKE 'claimable'")) {
    sql(`ALTER TABLE ${table} DROP INDEX idx_outbox_due, DROP COLUMN claimable,
         ADD INDEX idx_outbox_due(status,next_retry_time,id);`);
  }
  sql(`CREATE TEMPORARY TABLE sample_ids(n INT PRIMARY KEY);
    INSERT INTO sample_ids WITH RECURSIVE d(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM d WHERE n<99)
      SELECT z.n*10000+x.n*100+y.n+1 FROM d z CROSS JOIN d x CROSS JOIN d y WHERE z.n<4;
    INSERT INTO ${table}(id,event_id,conversation_key,seq_no,private_message_id,status,next_retry_time,payload)
    SELECT n,UUID(),CONCAT('P:',1+(n-1)%2000,'_4001'),(n-1) DIV 2000+1,n,
      IF(n>38000,IF(n%2,'RETRY','READY'),IF(n%3,'PUBLISHED','OFFLINE')),
      TIMESTAMPADD(SECOND,(n-1) DIV 2 - 20000,NOW(3)),JSON_ARRAY(REPEAT('m',300))
    FROM sample_ids ORDER BY n;
    ANALYZE TABLE ${table};`);
  const old = measure(previous);
  assert.equal(pick(previous), 38001);
  const all = q => sql(q.split(' LIMIT 1')[0].replace(/SELECT .*? FROM /, 'SELECT o.id FROM '));
  const ids = all(previous);
  assert.equal(ids.split('\n').length, 2000);
  sql(migration + '\nANALYZE TABLE ' + table);
  const now = measure(current);
  assert.equal(pick(current), 38001);
  assert.equal(all(current), ids);
  assert.ok(old.rows === 2000 && old.sort && now.rows === 1 && !now.sort, JSON.stringify({ old, now }));
  console.log('PASS 到期候选访问行数', old.rows, '→', now.rows, '排序', old.sort, '→', now.sort, '2000 个队首顺序相同');

  sql(`UPDATE ${table} SET status='DEAD' WHERE id=36001;
    UPDATE ${table} SET status='CLAIMED',attempt_id=UUID(),lease_until=NOW(3)+INTERVAL 1 HOUR WHERE id=36002;
    UPDATE ${table} SET status='RETRY',next_retry_time=NOW(3)+INTERVAL 1 HOUR WHERE id=36003;
    INSERT INTO ${table}(event_id,conversation_key,seq_no,private_message_id,payload,next_retry_time)
      SELECT UUID(),conversation_key,seq_no+2,40001,payload,next_retry_time FROM ${table} WHERE id=38004;`);
  assert.equal(pick(previous), 38004);
  assert.equal(all(previous), all(current));
  await checkLocks();

  const request = sql(`CREATE TEMPORARY TABLE sample_request LIKE im_send_request;
    INSERT INTO sample_request(sender_id,local_id,request_hash,private_message_id)
    SELECT 1+id%2000,CONCAT('req',id),REPEAT('a',32),id FROM ${table};
    EXPLAIN SELECT request_hash,private_message_id,group_message_id FROM sample_request
    WHERE sender_id=2 AND local_id='req38001' FOR UPDATE;`).split('\t');
  assert.equal(request[4], 'const');
  assert.equal(request[6], 'PRIMARY');
  assert.equal(request[9], '1');
  console.log('PASS 40000 条幂等记录按发送者及本地标识使用主键单行定位');
} finally {
  sql('DROP TABLE ' + table);
}
