// 只在临时表上比较原版查询形状与不同索引，不改业务表或消息内容。
import assert from 'node:assert/strict';
import { sql } from './mysql.mjs';

const candidates = [
  ['private', 'idx_private_local', 'conv_key,local_id'],
  ['group', 'idx_group_local', 'group_id,local_id']
];
// 按现有业务表克隆结构，再只在临时表上切换候选索引。
for (const [kind, name, columns] of candidates) {
  const actual = sql(`SELECT GROUP_CONCAT(column_name ORDER BY seq_in_index)
    FROM information_schema.statistics WHERE table_schema=DATABASE()
    AND table_name='im_${kind}_message' AND index_name='${name}' AND non_unique=1`);
  assert.equal(actual, columns, '请先运行本分支的建表脚本：' + name);
}
const remove = candidates.map(([kind, name]) => 'ALTER TABLE sample_' + kind + ' DROP INDEX ' + name + ';').join('\n');
const apply = candidates.map(([kind, name, columns]) => 'ALTER TABLE sample_' + kind + ' ADD INDEX ' + name + ' (' + columns + ');').join('\n');

const queries = [
  [
    '私聊正在发送恢复',
    "SELECT * FROM sample_private WHERE conv_key='1_2' AND local_id IN ('p24999','p24788') AND send_time>=@since ORDER BY seq_no LIMIT 100"
  ],
  [
    '群聊正在发送恢复',
    "SELECT * FROM sample_group WHERE group_id=1 AND local_id IN ('g24999','g24788') AND send_time>=@join_time ORDER BY seq_no LIMIT 100"
  ],
  [
    '私聊序号历史',
    "SELECT * FROM sample_private WHERE conv_key='1_2' AND seq_no BETWEEN 24001 AND 24100 AND send_time>=@since ORDER BY seq_no LIMIT 100"
  ],
  [
    '群聊序号历史',
    'SELECT * FROM sample_group WHERE group_id=1 AND seq_no BETWEEN 24001 AND 24100 AND send_time>=@join_time ORDER BY seq_no LIMIT 100'
  ],
  ['低频私聊末条', "SELECT * FROM sample_private WHERE conv_key='4_5' ORDER BY id DESC LIMIT 1"],
  ['低频群末条', 'SELECT * FROM sample_group WHERE group_id=4 ORDER BY id DESC LIMIT 1'],
  ['低频群补拉', 'SELECT * FROM sample_group WHERE id>30050 AND group_id IN (4) ORDER BY id DESC LIMIT 10000'],
  ['跨群补拉', 'SELECT * FROM sample_group WHERE id>19500 AND group_id IN (1,2) ORDER BY id DESC LIMIT 10000'],
  ['活跃群补拉', 'SELECT * FROM sample_group WHERE id>30000 AND group_id IN (3) ORDER BY id DESC LIMIT 10000'],
  ['私聊补拉', 'SELECT * FROM sample_private WHERE id>19500 AND send_time>=@since AND (send_id=1 OR recv_id=1) ORDER BY id DESC LIMIT 10000'],
  ['低频私聊补拉', 'SELECT * FROM sample_private WHERE id>30050 AND send_time>=@since AND (send_id=4 OR recv_id=4) ORDER BY id DESC LIMIT 10000'],
  ['群时间窗', 'SELECT id FROM sample_group WHERE send_time<=@cut ORDER BY send_time DESC,id DESC LIMIT 1'],
  ['低频群补拉复核时间', 'SELECT * FROM sample_group WHERE id>30050 AND send_time>=@since AND group_id IN (4) ORDER BY id DESC LIMIT 10000'],
  ['跨群补拉复核时间', 'SELECT * FROM sample_group WHERE id>19500 AND send_time>=@since AND group_id IN (1,2) ORDER BY id DESC LIMIT 10000'],
  ['活跃群补拉复核时间', 'SELECT * FROM sample_group WHERE id>30000 AND send_time>=@since AND group_id IN (3) ORDER BY id DESC LIMIT 10000'],
  ['群时间窗外最后一条', 'SELECT id FROM sample_group WHERE send_time<@cut ORDER BY send_time DESC,id DESC LIMIT 1'],
  ['群时间边界', 'SELECT * FROM sample_group WHERE id>30050 AND send_time>=@base+INTERVAL 30075 SECOND AND group_id IN (4) ORDER BY id DESC LIMIT 10000'],
  ['冷缓存私聊', "SELECT MAX(id) FROM sample_private WHERE conv_key IN ('1_3','4_5') AND id>29900 AND id<=30095 AND send_time>=@since GROUP BY conv_key"],
  ['冷缓存群聊', 'SELECT MAX(id) FROM sample_group WHERE group_id IN (2,4) AND id>29900 AND id<=30095 AND send_time>=@since GROUP BY group_id']
];
// 比较所有返回的主键及其顺序，而不只比较条数。两轮在同一连接使用同一时间边界。
const plans = queries
  .map(
    ([, q], i) => `SELECT 'case:${i}';
  EXPLAIN ANALYZE ${q};
  SELECT 'ids:';
  ${q.replace('SELECT *', 'SELECT id')};`
  )
  .join('\n');
const results = sql(`
CREATE TEMPORARY TABLE sample_private LIKE im_private_message;
CREATE TEMPORARY TABLE sample_group LIKE im_group_message;
${remove}
SET @base=NOW(3)-INTERVAL 2 DAY;
SET @since=NOW(3)-INTERVAL 60 DAY;
SET @join_time=@base+INTERVAL 200 SECOND;
SET @cut=@base+INTERVAL 1000 SECOND;
CREATE TEMPORARY TABLE samples(n INT PRIMARY KEY,k INT,seq INT);
INSERT INTO samples WITH RECURSIVE d(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM d WHERE n<99),
nums AS (SELECT 10000*z.n+100*x.n+y.n+1 AS n FROM d x CROSS JOIN d y CROSS JOIN d z WHERE z.n<10)
SELECT n,CASE WHEN n<=25000 THEN 1 WHEN n<=30000 THEN 2 WHEN n<=30100 THEN 4 ELSE 3 END,
n-CASE WHEN n<=25000 THEN 0 WHEN n<=30000 THEN 25000 WHEN n<=30100 THEN 30000 ELSE 30100 END FROM nums;
INSERT INTO sample_group(id,local_id,seq_no,group_id,send_id,content,type,status,send_time)
SELECT n,CONCAT('g',n),seq,k,k,REPEAT('m',64),0,1,@base+INTERVAL n SECOND FROM samples ORDER BY n;
INSERT INTO sample_private(id,local_id,seq_no,conv_key,send_id,recv_id,content,type,status,send_time)
SELECT n,CONCAT('p',n),seq,ELT(k,'1_2','1_3','10_11','4_5'),
IF(n%2,ELT(k,1,1,10,4),ELT(k,2,3,11,5)),IF(n%2,ELT(k,2,3,11,5),ELT(k,1,1,10,4)),REPEAT('m',64),0,1,@base+INTERVAL n SECOND FROM samples ORDER BY n;
${plans}
SELECT '----';
${apply}
${plans}
`);
function parse(text) {
  return text
    .trim()
    .split(/case:\d+\r?\n/)
    .slice(1)
    .map((part) => {
      const [plan, ids] = part.split('ids:');
      const access = plan
        .split('\n')
        .filter((line) => /Index (?:range scan|lookup|scan)|Table scan|Covering index/i.test(line))
        .map((line) => ({ index: line.match(/using (\w+)/)?.[1] || 'scan', rows: Number(line.match(/actual time=.*?rows=(\d+)/)?.[1]) }));
      return { access, ids: ids.trim() };
    });
}
const [before, after] = results.split('----').map(parse);
assert.equal(before.length, queries.length);
assert.equal(after.length, queries.length);
for (const [i, [label]] of queries.entries()) {
  const prev = before[i],
    next = after[i];
  // 批量补偿只取主键集合，原版离线服务在最终合并后排序。
  if (label.startsWith('冷缓存')) {
    for (const result of [prev, next]) result.ids = result.ids.split('\n').sort().join('\n');
    assert.equal(next.ids, '30000\n30095');
  }
  if (label.endsWith('复核时间')) {
    const original = queries.findIndex(([name]) => name === label.slice(0, -4));
    assert.equal(next.ids, after[original].ids, label);
  }
  if (label === '群时间窗外最后一条') assert.equal(next.ids, '999');
  if (label === '群时间边界') assert.equal(next.ids, Array.from({ length: 26 }, (_, i) => 30100 - i).join('\n'));
  assert.ok(prev.ids.length, label);
  assert.equal(next.ids, prev.ids, label + ' 主键或顺序改变');
  const fmt = (list) => list.map((node) => node.index + ':' + node.rows).join(' + ');
  console.log(label, fmt(prev.access), '->', fmt(next.access), '结果', next.ids.split('\n').length);
  if (i < 2) {
    assert.equal(next.ids, '24788\n24999');
    assert.deepEqual(next.access, [{ index: candidates[i][1], rows: 2 }]);
  } else if (i < 4) {
    assert.equal(next.ids.split('\n').length, 100);
    assert.deepEqual(next.access, prev.access);
  }
}
