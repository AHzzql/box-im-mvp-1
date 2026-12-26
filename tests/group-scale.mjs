// 仅使用当前连接的临时表，测量公共资料版本扩散的写入量及双向增量读取。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sql } from './mysql.mjs';

const source = file=>readFileSync(new URL('../im-platform/src/main/java/com/bx/implatform/'+file,import.meta.url),'utf8');
const service=source('service/impl/GroupServiceImpl.java');
assert.match(service,/eq\(GroupMember::getQuit, false\)[\s\S]*lt\(GroupMember::getVersion, member.getVersion\(\)\).or\(\).isNull\(GroupMember::getVersion\)/);
const limit=Number(source('contant/Constant.java').match(/MAX_GROUP_MEMBER = (\d+)L/)[1]);
assert.equal(limit,3000);
const sizes=[50,500,limit];
const setup = `CREATE TEMPORARY TABLE sample_members LIKE im_group_member;
CREATE TEMPORARY TABLE sample_nums(n INT PRIMARY KEY);
SET SESSION cte_max_recursion_depth=3002;
INSERT INTO sample_nums WITH RECURSIVE seq AS (SELECT 1 n UNION ALL SELECT n+1 FROM seq WHERE n<=${limit}) SELECT n FROM seq;
-- 1000 个背景群，用户 4 已在其中，增量查询不应取回未变化的背景群。
CREATE TEMPORARY TABLE sample_users AS SELECT n FROM sample_nums WHERE n<=100;
INSERT INTO sample_members(group_id,user_id,version)
SELECT 10000+a.n,b.n,1 FROM sample_nums a CROSS JOIN sample_users b WHERE a.n<=1000;
${sizes.map(size=>`INSERT INTO sample_members(group_id,user_id,version,quit,is_dnd,remark_group_name)
SELECT ${size},n,CASE n WHEN 1 THEN 10 WHEN 2 THEN 11 WHEN 3 THEN NULL ELSE 1 END,
  n>${size},n=4,IF(n=4,'personal','') FROM sample_nums WHERE n<=${size+1};`).join('\n')}`;
const runs = [];
for (let i=0;i<5;i++) {
  for (const size of i%2?sizes.slice().reverse():sizes) {
    runs.push(`START TRANSACTION;
SET @t=NOW(6);
UPDATE sample_members SET version=10 WHERE group_id=${size} AND quit=0 AND (version<10 OR version IS NULL);
SELECT 'run',${size},ROW_COUNT(),TIMESTAMPDIFF(MICROSECOND,@t,NOW(6));
SELECT 'check',SUM(version=10),SUM(user_id=2 AND version=11),SUM(quit=1 AND version=1),
   SUM(user_id=4 AND version=10 AND is_dnd=1 AND remark_group_name='personal')
FROM sample_members WHERE group_id=${size};
SELECT 'delta',COUNT(*),MIN(group_id) FROM sample_members WHERE user_id=4 AND version>9;
${i===0?"EXPLAIN ANALYZE SELECT * FROM sample_members WHERE user_id=4 AND version>9;":''}
ROLLBACK;`);
  }
}
const output = sql(setup + runs.join('\n') + `
SELECT 'restored',COUNT(*),SUM(version=10),SUM(version IS NULL) FROM sample_members;`);
const stats = new Map(sizes.map(size=>[size,[]]));
const results=output.split(/\r?\n/);
const samples=results.filter(l=>/^(run|check|delta|restored)\t/.test(l));
assert.equal(samples.length,3*runs.length+1);
for (let i=0;i<runs.length;i++) {
  const [,size,changed,us]=samples[i*3].split('\t').map(Number);
  assert.equal(changed,size-2); // 群主已写，另一个成员已有更高版本
  assert.equal(samples[i*3+1],['check',size-1,1,1,1].join('\t'));
  assert.equal(samples[i*3+2],['delta',1,size].join('\t'));
  stats.get(size).push(us);
}
assert.equal(samples.at(-1),'restored\t103553\t3\t3');
for(const [size,times] of stats) {
  assert.equal(times.length,5);
  console.log('在群',size,'批量更新',size-2,'中位微秒',times.sort((a,b)=>a-b)[2]);
}
const scans=results.filter(l=>/scan|lookup/i.test(l));
assert.ok(scans.length>=sizes.length);
console.log(scans.join('\n'));
console.log('PASS 1000 个背景群，个人版本、退出行、备注与免打扰未覆盖，用户增量仅目标群，15 次回滚');
