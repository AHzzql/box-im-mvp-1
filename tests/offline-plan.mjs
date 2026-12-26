// 只读现有私聊主键，临时副本仅生成合成消息，不写入检查库业务表。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sql } from './mysql.mjs';

const begin = 'START TRANSACTION READ ONLY; SET @since=NOW(3)-INTERVAL 60 DAY;';
const current = 'im_private_message';
const sample = 'offline_sample';
// 直接使用服务中的条件，核对参数顺序、默认关闭及首次加载旁路。
const source = readFileSync(new URL(
  '../im-platform/src/main/java/com/bx/implatform/service/impl/PrivateMessageServiceImpl.java', import.meta.url
), 'utf8');
assert.ok(source.includes('@Value("${im.offline.private-upper-bound:false}")'));
const match = source.match(/if \(privateOfflineUpperBound && minId > 0\) \{\s*wrapper\.apply\("""([\s\S]*?)""", session\.getUserId\(\), minId\);/);
assert.ok(match, '增量主键上界缺失或绑定方式改变');
const bound = match[1].trim();
function query(table, user, min, limited, cols='id') {
  // MySQL 不支持多次引用同一张临时表，两个子查询各用一份相同数据。
  let cap = bound.replaceAll('{0}', user).replaceAll('{1}', min);
  if (table === sample) cap = cap.replace(current, 'offline_recv').replace(current, 'offline_send');
  return `SELECT ${cols} FROM ${table} WHERE id > ${min} AND send_time >= @since
    AND (send_id = ${user} OR recv_id = ${user})
    ${limited && min > 0 ? 'AND ' + cap : ''} ORDER BY id DESC LIMIT 10000;`;
}
function pair(table, user, min) {
  return [false, true].map(limited => "SELECT '#ids';" + query(table, user, min, limited)).join('\n');
}
function compare(rows, count) {
  const ids = rows.split('#ids').slice(1).map(section => section.trim());
  assert.equal(ids.length, count * 2);
  for (let i = 0; i < ids.length; i+=2) {
    assert.equal(ids[i], ids[i+1], '结果主键或顺序变化');
  }
  return ids.filter((_,i) => i%2 === 0).map(list => list === '' ? [] : list.split(/\r?\n/).map(Number));
}

// 按用户选择末条与倒数第四条的游标；每对查询在同一快照比较，只读主键。
const users = sql(begin + `
  WITH messages AS (
    SELECT send_id uid,id FROM im_private_message
    UNION ALL SELECT recv_id,id FROM im_private_message WHERE send_id<>recv_id
  ), ranked AS (
    SELECT uid,id,ROW_NUMBER() OVER(PARTITION BY uid ORDER BY id DESC) rn FROM messages
  )
  SELECT uid,MAX(id),IFNULL(MAX(IF(rn=4,id,NULL)),0),COUNT(*) FROM ranked GROUP BY uid ORDER BY MAX(id),uid;
  ROLLBACK;`);
const accounts = users ? users.split(/\r?\n/).map(row => {
  assert.match(row, /^\d+\t\d+\t\d+\t\d+$/);
  return row.split('\t');
}) : [];
const cursors = accounts.flatMap(([u,last,fourth]) =>
  fourth !== '0' ? [[u,last], [u,fourth]] : [[u,last]]);
for (let i=0; i<cursors.length; i+=32) {
  const batch = cursors.slice(i,i+32);
  const result = sql(begin + batch.map(([u,m]) => pair(current,u,m)).join('\n') + 'ROLLBACK;');
  compare(result,batch.length);
}
console.log('PASS 检查库私聊增量结果及顺序',cursors.length);

// 另取检查库中最近一条最早、且历史足够多的账号。只看执行计划，不读取消息内容。
const cold = accounts.find(([, , , count]) => Number(count) >= 10000);
if (cold) {
  const [user,last,fourth] = cold;
  for (const [name,min] of [['末条以后',last],['倒数第四条以后',fourth]]) {
    const plans = sql(begin + [false,true].map(cap =>
      "SELECT '#plan'; EXPLAIN ANALYZE " + query(current,user,min,cap,'*')).join('\n') + 'ROLLBACK;').split('#plan').slice(1);
    assert.equal(plans.length,2);
    for (const [i,plan] of plans.entries()) {
      assert.match(plan, /actual time=/);
      const steps = plan.trim().split('\n').map(l=>l.trim());
      const scans = steps.filter(l=>/scan|lookup/i.test(l));
      console.log('检查库', name, i?'上界':'原版', scans.length ? scans : steps.slice(0,1));
    }
  }
}

// 单联系人、多联系人、收发混合、中等历史、过期边界、热区末尾及不存在的用户。
const create = `
CREATE TEMPORARY TABLE offline_sample LIKE im_private_message;
CREATE TEMPORARY TABLE offline_recv LIKE im_private_message;
CREATE TEMPORARY TABLE offline_send LIKE im_private_message;
${begin}
SET SESSION cte_max_recursion_depth=100001;
INSERT INTO offline_sample(id,local_id,seq_no,send_id,recv_id,conv_key,content,type,status,send_time)
WITH RECURSIVE seq AS (SELECT 1 AS n UNION ALL SELECT n+1 FROM seq WHERE n<100000),
  messages AS (
    SELECT n, CASE WHEN n<=10000 THEN 1 WHEN n<=20000 THEN 2 WHEN n<=21000 THEN 3
      WHEN n<=22000 THEN 4 WHEN n<=50000 THEN 5 WHEN n<=80000 THEN 6 ELSE 7 END AS a,
      100+IF(n<=10000,0,MOD(n,101)) AS b FROM seq)
SELECT n, CONCAT('m',n), n, IF(a=4,b,a), IF(a=4,a,b),CONCAT(a,'_',b),REPEAT('t',80),0,1,
  TIMESTAMPADD(MICROSECOND,1000*(n-8500),@since) FROM messages;
INSERT INTO offline_recv SELECT * FROM offline_sample;
INSERT INTO offline_send SELECT * FROM offline_sample;
`;
const cases = [[1,8498,1501],[1,9997,3],[1,10000,0],[2,19997,3],[2,20000,0],[3,20997,3],
  [3,21000,0],[4,21997,3],[4,22000,0],[5,22000,10000],[5,49997,3],[5,50000,0],
  [6,79997,3],[7,99997,3],[7,100000,0],[100,99900,1],[999,42,0]];
const verify = cases.map(([u,m])=>pair(sample,u,m)).join('\n');
const counters = "SHOW SESSION STATUS LIKE 'Handler_read%';";
// 读取请求含子查询。稀疏增量交替执行直接查询，计时含结果传输，不作硬性延迟断言。
const runs = [];
const rounds = 6;
for (const [user,min,size] of cases) {
  if (size > 3) continue;
  for (let i = 0; i < rounds; i++) {
    for (const limited of (i%2===0 ? [false,true] : [true,false])) {
      runs.push(`SELECT '#run',${Number(limited)};${counters}SET @start=NOW(6);
        ${query(sample,user,min,limited,'*')}
        SELECT 'us', TIMESTAMPDIFF(MICROSECOND,@start,NOW(6));${counters}`);
    }
  }
}
const plans = [false, true].map(cap => "SELECT '#plan'; EXPLAIN ANALYZE " + query(sample,1,9997,cap,'*'));
const [keys, times, ...explain] = sql(create + verify + "SELECT '#times';" + runs.join('\n')
  + plans.join('\n') + 'ROLLBACK;').split(/#times|#plan/);
assert.equal(explain.length, 2);
for (const plan of explain) {
  console.log('3 条冷私聊', plan.split('\n').filter(line=>/scan|lookup/i.test(line)).map(line=>line.trim()));
}
const results = compare(keys,cases.length);
assert.deepEqual(results.map(r=>r.length),cases.map(c=>c[2]));
assert.equal(results[0].at(-1),8500);
assert.equal(results[9].at(-1),40001);
console.log('PASS 临时样本',cases.length,'含过期、时间下界和满页');
const blocks = times.split('#run').slice(1);
assert.equal(blocks.length,runs.length);
function median(arr) {
  arr.sort((a,b) => a-b);
  return (arr[rounds/2 - 1] + arr[rounds/2])/2;
}
for (const [user,min,size] of cases) {
  if (size>3) continue;
  const values = [[],[]];
  for (let i = 0; i < 2*rounds; i++) {
    const block = blocks.shift();
    const reads=Array.from(block.matchAll(/Handler_read\w+\s+(\d+)/g), m=>Number(m[1]));
    assert.equal(reads.length,14);
    values[Number(block.trimStart()[0])].push({
      reads:reads.slice(7).reduce((sum,v,j)=>sum+v-reads[j],0),
      us:Number(block.match(/us\s+(\d+)/)[1])
    });
  }
  console.log('用户',user,'游标',min,'返回',size,'读取请求/微秒',values.map(v=>
    median(v.map(t=>t.reads))+'/'+median(v.map(t=>t.us))).join(' -> '));
}
