// 仅创建连接级临时表；从 4bb4c0ff 的建表文件提取原始索引，重跑不依赖业务库中的样本量。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { sql } from './mysql.mjs';
const schema = execFileSync('git', ['show', '4bb4c0ff:db/im-platform.sql'], { encoding: 'utf8' });
function probe(name) {
  const table = 'im_' + name;
  const start = schema.indexOf('create table `' + table + '`');
  assert.ok(start >= 0);
  return schema.slice(start, schema.indexOf(';', start) + 1).replace('create table `' + table + '`', 'CREATE TEMPORARY TABLE sample_' + name);
}
const queries = [
  ['sample_group_member', 'group_id=1 AND version>1995', 'idx_group_version'],
  ['sample_group_member', 'user_id=1 AND version>2495', 'idx_user_version'],
  ['sample_friend', 'user_id=1 AND version>995', 'idx_friend_version']
];
const queriesSql = queries.map(([table, condition]) => 'EXPLAIN ANALYZE SELECT * FROM ' + table + ' WHERE ' + condition + ';').join('\n');
const results = sql(`
${probe('group_member')}
${probe('friend')}
CREATE TEMPORARY TABLE sample_n(n INT PRIMARY KEY);
INSERT INTO sample_n WITH RECURSIVE digits(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM digits WHERE n<99)
SELECT x.n*100+y.n+1 FROM digits x CROSS JOIN digits y;
INSERT INTO sample_group_member(group_id,user_id,version)
 SELECT IF(n<=2000,1,n),IF(n BETWEEN 2001 AND 2500,1,n+1),n FROM sample_n;
INSERT INTO sample_friend(user_id,friend_id,friend_nick_name,version)
 SELECT IF(n<=1000,1,n),n+1,CONCAT('同学',n),n FROM sample_n;
${queriesSql}
SELECT '----';
ALTER TABLE sample_group_member ADD INDEX idx_group_version(group_id,version), ADD INDEX idx_user_version(user_id,version);
ALTER TABLE sample_friend ADD INDEX idx_friend_version(user_id,version);
${queriesSql}
`);
const [before, after] = results.split('----');
console.log(results);
for (const [table, condition, index] of queries) {
  assert.ok(!before.includes(index));
  assert.ok(after.includes(index), table + ' ' + condition);
}
