// 停止写入后运行。只比对检查库、专用桶，不从文件名推断上传者，不自动修复或删除。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { checkService, sql } from './mysql.mjs';
checkService('minio');

const rows = text => text ? text.split('\n').map(line=>JSON.parse(line)) : [];
const objects = new Map();
const listing = execFileSync('docker',['exec','boxim-mvp-1-check-minio-1','sh','-c',
  'export MC_HOST_ck="http://$MINIO_ROOT_USER:$MINIO_ROOT_PASSWORD@127.0.0.1:9000"; mc ls --json --recursive ck/box-im'
], {encoding:'utf8', maxBuffer:32*1024*1024}).trim();
for (const item of rows(listing)) {
  assert.equal(item.status,'success');
  if (item.type==='file') objects.set(item.key,item.size);
}
const registered = new Set();
const files = rows(sql('SELECT JSON_ARRAY(id,file_path,compressed_path,file_size,lifecycle) FROM im_file_info'));
let missing=0, wrongSize=0, retry=0, mismatch=0, unresolved=0, links=0;
for (const [,url,thumb,size,state] of files) {
  if (state==='DELETING') retry++;
  for (const path of new Set([url,thumb].filter(Boolean))) {
    const prefix='/box-im/';
    assert.ok(path.includes(prefix));
    const key=path.slice(path.indexOf(prefix)+prefix.length);
    registered.add(key);
    if (state==='DELETING') continue; // 两个对象可能只删掉了一个。
    if (!objects.has(key)) missing++;
    else if (path===url && objects.get(key)!==size) wrongSize++;
  }
}
for (const kind of ['private','group']) {
  const stats = sql(`SELECT COUNT(*),COUNT(m.file_id),
    COALESCE(SUM(m.file_id IS NOT NULL AND NOT (
      f.lifecycle<>'DELETING' AND f.file_type=IF(m.type=1,1,0)
      AND CAST(f.file_path AS BINARY) <=> CAST(JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(m.content),m.content,'{}'),
             IF(m.type=1,'$.originUrl','$.url'))) AS BINARY)
      AND (m.type=2 OR CAST(f.compressed_path AS BINARY) <=> CAST(JSON_UNQUOTE(JSON_EXTRACT(
             IF(JSON_VALID(m.content),m.content,'{}'),'$.thumbUrl')) AS BINARY))
    )),0)
    FROM im_${kind}_message m LEFT JOIN im_file_info f ON f.id=m.file_id WHERE m.type IN (1,2)`);
  const [total,bound,errors]=stats.split('\t').map(Number);
  unresolved+=total-bound;
  mismatch+=errors;
  links+=bound;
}
for (const table of ['im_user','im_group']) {
  mismatch+=Number(sql(`SELECT COUNT(*) FROM ${table} a JOIN im_file_info f ON f.id=a.avatar_file_id
    WHERE f.file_type<>1 OR f.lifecycle='DELETING' OR NOT (CAST(f.file_path AS BINARY) <=> CAST(a.head_image AS BINARY))
       OR NOT (CAST(f.compressed_path AS BINARY) <=> CAST(a.head_image_thumb AS BINARY))`));
  unresolved+=Number(sql(`SELECT COUNT(*) FROM ${table} WHERE avatar_file_id IS NULL
    AND (COALESCE(head_image,'')<>'' OR COALESCE(head_image_thumb,'')<>'')`));
}
const unregistered=[...objects.keys()].filter(key=>!registered.has(key)).length;
console.log('文件记录',files.length,'存储对象',objects.size,'消息关联',links,'未关联待核对',unresolved,
  '删除待重试',retry,'对象缺失',missing,'大小不符',wrongSize,'未登记对象',unregistered,'关联不符',mismatch);
assert.equal(missing+wrongSize+unregistered+mismatch,0);
console.log('PASS 已关联正文及头像地址、原文件字节数、缩略图和桶对象清单核对');
