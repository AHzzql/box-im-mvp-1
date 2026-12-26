// 仅比较检查栈的临时表。两类会话各 20000 行，包含空、稀疏、已读和未读场景。
import assert from 'node:assert/strict';
import { sql } from './mysql.mjs';

const candidates = [
  ['private','idx_private_read','send_id,recv_id,status,id'],
  ['group','idx_group_receipt','group_id,receipt,id']
];
const queries = [
  ['私聊已读冷查（无）','SELECT id FROM rp_private WHERE send_id=1 AND recv_id=3 AND status=3 ORDER BY id DESC LIMIT 1'],
  ['私聊已读冷查（有）','SELECT id FROM rp_private WHERE send_id=2 AND recv_id=3 AND status=3 ORDER BY id DESC LIMIT 1'],
  ['群内无回执','SELECT id,send_id,local_id,send_time,receipt_ok FROM rp_group WHERE group_id=1 AND receipt=1 AND send_id<>3 AND send_time>=CURRENT_DATE AND status<>2 AND id>0 AND id<=40000 ORDER BY id LIMIT 10'],
  ['群内稀疏回执','SELECT id,send_id,local_id,send_time,receipt_ok FROM rp_group WHERE group_id=2 AND receipt=1 AND send_id<>3 AND send_time>=CURRENT_DATE AND status<>2 AND id>0 AND id<=40000 ORDER BY id LIMIT 10'],
  ['批量核对私聊进度','SELECT send_id,MAX(id) FROM rp_private WHERE send_id IN (1,2) AND recv_id=3 AND status=3 GROUP BY send_id'],
  ['私聊会话历史','SELECT id FROM rp_private WHERE conv_key=\'1_3\' AND seq_no BETWEEN 100 AND 199 ORDER BY seq_no LIMIT 100'],
  ['群聊会话历史','SELECT id FROM rp_group WHERE group_id=1 AND seq_no BETWEEN 100 AND 199 ORDER BY seq_no LIMIT 100']
];
let remove='',apply='';
for(const [kind,index,fields] of candidates){
  const existing=sql(`SELECT GROUP_CONCAT(column_name ORDER BY seq_in_index) FROM information_schema.statistics
    WHERE table_schema=DATABASE() AND table_name='im_${kind}_message' AND index_name='${index}'`);
  if (existing!=='NULL') {
    assert.equal(existing,fields);
    remove+=`ALTER TABLE rp_${kind} DROP INDEX ${index};\n`;
  }
  apply+=`ALTER TABLE rp_${kind} ADD INDEX ${index} (${fields});\n`;
}
const suite=queries.map(([,query])=>`SELECT '##plan'; EXPLAIN ANALYZE ${query}; SELECT '##ids'; ${query};`).join('\n');
const output=sql(`
  CREATE TEMPORARY TABLE rp_private LIKE im_private_message;
  CREATE TEMPORARY TABLE rp_group LIKE im_group_message;
  ${remove}
  CREATE TEMPORARY TABLE nums(n INT PRIMARY KEY,k INT,s INT);
  INSERT INTO nums WITH RECURSIVE d(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM d WHERE n<99),
    x AS (SELECT a.n*10000+b.n*100+c.n AS i FROM d a,d b,d c WHERE a.n<4)
    SELECT i+1,MOD(i,2)+1,FLOOR(i/2)+1 FROM x;
  INSERT INTO rp_private(id,send_id,recv_id,seq_no,local_id,conv_key,type,status)
    SELECT n,k,3,s,CONCAT('p',n),CONCAT(k,'_3'),0,IF(k=2 AND s<=5000,3,1) FROM nums;
  INSERT INTO rp_group(id,send_id,group_id,seq_no,local_id,type,status,receipt)
    SELECT n,1,k,s,CONCAT('g',n),0,0,k=2 AND MOD(s,1000)=0 FROM nums;
  ${suite}
  ${apply}
  ${suite}
`).split('##plan\n').slice(1).map(s=>{
  const [plan,ids]=s.split('##ids');
  const reads=[...plan.matchAll(/actual time=[^)]*rows=(\d+) loops=/g)];
  return {plan,ids:ids.trim(),rows:Number(reads.at(-1)[1])};
});
assert.equal(output.length,queries.length*2);
queries.forEach(([name],i)=>{
  const a=output[i],b=output[i+queries.length];
  assert.equal(b.ids,a.ids,name);
  if(i<4) assert.ok(b.rows<a.rows,b.plan);
  if(i>=5) assert.equal(b.rows,a.rows,b.plan);
  console.log(name,a.rows,'→',b.rows,'结果一致',b.plan.trim().split('\n').at(-1).split('  (cost')[0].substring(0,130));
});
