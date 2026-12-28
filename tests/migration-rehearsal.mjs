// 仅从仓库脚本和自建样本生成副本。禁用网络、外部挂载和端口，不接受既有数据库地址。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

assert.ok(process.argv.includes('--disposable'),'必须明确指定 --disposable');
const docker = (args, input, env=process.env) => execFileSync('docker',args,{
  input, env, timeout:60000, maxBuffer:32*1024*1024, stdio:'pipe', windowsHide:true
});
// 历史升级演练使用合并前同一提交的部署清单与脚本，当前部署只使用统一建表文件。
const project = file => execFileSync('git', ['show', '5d384533:' + file], { encoding: 'utf8' });
const files = [...project('compose.yaml').matchAll(/\.\/db\/([^:]+\.sql):\/docker-entrypoint-initdb.d\/(\d+)-/g)];
assert.deepEqual(files.map(m=>Number(m[2])),[1,2,3,4,5,6,7,8,9,10]);
const migration = n => project('db/'+files[n-1][1]);
const sample = `
INSERT INTO im_user(id,user_name,nick_name,password,head_image,head_image_thumb) VALUES
 (1,'test-a','甲','fixture','img/1','thumb/1'),(2,'test-b','乙','fixture','img/1','thumb/unknown');
INSERT INTO im_friend(user_id,friend_id,friend_nick_name) VALUES (1,2,'乙'),(2,1,'甲');
INSERT INTO im_group(id,name,owner_id,head_image,head_image_thumb) VALUES (1,'讨论组',1,'img/1','thumb/1');
INSERT INTO im_group_member(group_id,user_id,version,created_time) VALUES
 (1,1,5,'2025-12-01 10:00:00.123'),(1,2,6,'2025-12-01 10:00:00.456');
INSERT INTO im_file_info(id,file_name,file_path,file_size,file_type,compressed_path,md5)
 VALUES (1,'one.png','img/1',212,1,'thumb/1','img'),(2,'two.txt','file/2',31,0,NULL,'doc');
SET SESSION cte_max_recursion_depth=10001;
INSERT INTO im_private_message(id,local_id,seq_no,send_id,recv_id,conv_key,content,type,status,send_time)
WITH RECURSIVE seq AS (SELECT 1 n UNION ALL SELECT n+1 FROM seq WHERE n<10000)
SELECT n,CONCAT('p',n),n,1,2,'1_2',
 CASE n WHEN 1 THEN JSON_OBJECT('originUrl','img/1','thumbUrl','thumb/1')
 WHEN 2 THEN JSON_OBJECT('url','file/2') WHEN 3 THEN '{'
 WHEN 4 THEN JSON_OBJECT('originUrl','img/1','thumbUrl','other')
 WHEN 5 THEN JSON_OBJECT('url','FILE/2') ELSE CONCAT('消息 ',n) END,
 CASE n WHEN 1 THEN 1 WHEN 2 THEN 2 WHEN 3 THEN 2 WHEN 4 THEN 1 WHEN 5 THEN 2 ELSE 0 END,
 MOD(n,4),TIMESTAMPADD(MICROSECOND,n*1000,'2025-12-01 11:00:00') FROM seq;
INSERT INTO im_group_message(id,local_id,seq_no,group_id,send_id,content,type,receipt,send_time)
 SELECT id,CONCAT('g',id),seq_no,1,1,content,type,MOD(id,50)=0,send_time FROM im_private_message;
INSERT INTO im_message_deletion(user_id,chat_type,chat_id,message_id,delete_type) VALUES(2,1,1,8,1);
`;
const label = randomUUID();
const image = docker(['image','inspect','mysql:8.0','--format','{{.Id}}']).toString().trim();
assert.match(image,/^sha256:[a-f0-9]{64}$/);
const id = docker(['run','-d','--rm','--pull=never','--network=none','--tmpfs','/var/lib/mysql:rw,size=512m',
  '--label','boxim.rehearsal='+label,'--env','MYSQL_ROOT_PASSWORD','--env','TZ=Asia/Shanghai',image],
  undefined,{...process.env, MYSQL_ROOT_PASSWORD:randomUUID()}).toString().trim();
assert.match(id,/^[a-f0-9]{64}$/);
const exec = (command, input) => docker(['exec','-i',id,'sh','-ec','export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"; '+command],input);
const query = (db,q)=>exec('exec mysql --default-character-set=utf8mb4 --batch --raw --skip-column-names -uroot '+db,q).toString().trim();
const backup = db=>exec('exec mysqldump -uroot --set-gtid-purged=OFF --skip-comments --skip-dump-date --skip-add-drop-table '+
  '--single-transaction --order-by-primary --hex-blob --no-tablespaces '+db);
try {
  const config=JSON.parse(docker(['inspect',id]).toString())[0];
  assert.equal(config.Config.Labels['boxim.rehearsal'],label);
  assert.equal(config.HostConfig.NetworkMode,'none');
  assert.equal(Object.keys(config.HostConfig.PortBindings||{}).length,0);
  assert.ok(config.Mounts.every(m=>m.Type==='tmpfs'));
  const start=Date.now();
  while(true) {
    try {exec('test "$(cat /proc/1/comm)" = mysqld && mysqladmin -uroot ping --silent'); break;}
    catch {assert.ok(Date.now()-start<60000,'临时库启动超时');await wait(700);}
  }
  query('mysql','CREATE DATABASE stage CHARACTER SET utf8mb4; CREATE DATABASE restored CHARACTER SET utf8mb4;');
  const run = q=>query('stage',q);
  for(let i=1;i<=4;i++) run(migration(i));
  run(sample);
  const info = `SELECT (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()),
    (SELECT COUNT(*) FROM information_schema.referential_constraints WHERE constraint_schema=DATABASE())`;
  assert.equal(run(info),'9\t7');
  console.log('MySQL',run('SELECT VERSION()'),'04 非空副本 9 表，私群各 10000 条');
  const names = run('SHOW TABLES').split('\n');
  const fields=names.map(t=>run('SHOW COLUMNS FROM '+t).split('\n').map(s=>s.split('\t')[0]));
  // 原列均按主键逐行逐列核对，十六进制避免分隔符和 NULL 歧义。
  const originals = db=>names.map((t,i)=>query(db,'SELECT '+fields[i].map(f=>'HEX(CAST(`'+f+'` AS BINARY))').join(',')+' FROM '+t+' ORDER BY id'));
  const old=originals('stage');
  const nextFileId=()=>Number(run('SHOW CREATE TABLE im_file_info').match(/AUTO_INCREMENT=(\d+)/)[1]);
  const before=nextFileId();
  const duplicates='SELECT COUNT(*) FROM (SELECT file_path FROM im_file_info GROUP BY file_path HAVING COUNT(*)>1) d';
  assert.equal(run(`START TRANSACTION; INSERT INTO im_file_info(file_name,file_path,file_size,file_type,md5)
    VALUES('dup','img/1',1,1,'dup'); ${duplicates}; ROLLBACK;`),'1');
  assert.equal(run(duplicates),'0');
  // 测试夹具也会消耗自增号，必须在演练写入结束后再划定停写备份点。
  console.log('重复地址探针回滚前后下一自增号',before,nextFileId());
  const snapshot=backup('stage');
  for(let i=5;i<=10;i++) {
    run(migration(i));
    if (i===5) assert.equal(run('SELECT (SELECT COUNT(*) FROM im_message_outbox),(SELECT COUNT(*) FROM im_send_request)'),'0\t0');
    if (i===9) {
      for(const t of ['im_private_message','im_group_message']) {
        assert.equal(run('SELECT id,file_id FROM '+t+' WHERE file_id IS NOT NULL ORDER BY id'),'1\t1\n2\t2');
      }
      assert.equal(run('SELECT id,avatar_file_id FROM im_user ORDER BY id'),'1\t1\n2\tNULL');
      assert.equal(run('SELECT avatar_file_id FROM im_group'),'1');
      assert.equal(run("SELECT COUNT(*) FROM im_file_info WHERE lifecycle='LEGACY'"),'2');
      assert.equal(run('SELECT COUNT(*) FROM im_file_upload'),'0');
    }
    console.log('PASS',files[i-1][1], run(info).split('\t').join(' 表 / '),'外键');
  }
  assert.equal(run(info),'12\t18');
  const indexes=run(`SELECT index_name,GROUP_CONCAT(column_name ORDER BY seq_in_index)
    FROM information_schema.statistics WHERE table_schema=DATABASE()
    AND index_name IN ('idx_outbox_due','idx_deletion_chat','idx_private_read','idx_group_receipt')
    GROUP BY index_name ORDER BY index_name`);
  assert.equal(indexes, ['idx_deletion_chat\tuser_id,chat_type,chat_id,message_id','idx_group_receipt\tgroup_id,receipt,id',
    'idx_outbox_due\tclaimable,next_retry_time,id','idx_private_read\tsend_id,recv_id,status,id'].join('\n'));
  originals('stage').forEach((data,i)=>assert.ok(data===old[i],'迁移改变原列 '+names[i]));
  console.log('PASS 旧列全量一致；新旧索引、头像和附件配对，未匹配和非法内容不误绑，未生成历史请求、事件或上传凭据');
  // 停写窗口内的回退：导入另一空库，绝不在升级库反向删列。
  query('restored',snapshot);
  assert.equal(query('restored',info),'9\t7');
  assert.ok(backup('restored').equals(snapshot),'回退后结构或数据与备份不符');
  console.log('PASS 04 备份恢复到独立空库，再导出字节相同，备份字节数',snapshot.length);
  for(let i=5;i<=10;i++) query('restored',migration(i));
  const redo=backup('restored'), upgraded=backup('stage');
  if (!redo.equals(upgraded)) {
    const lines=redo.toString().split('\n');
    const expected=upgraded.toString().split('\n');
    const diff=lines.findIndex((line,i)=>line!==expected[i]);
    assert.fail('恢复后重新升级导出差异，首个差异行 '+(diff+1)+'：'+
      [expected[diff],lines[diff]].map(s=>String(s).slice(0,160)).join(' / '));
  }
  console.log('PASS 回退后再执行 05–10，重新导出与首次升级相同');
} finally {
  docker(['stop','--time','12',id]);
}
