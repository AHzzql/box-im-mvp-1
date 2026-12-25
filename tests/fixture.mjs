// 仅在本分支独立实例创建样本。拒绝向任意 URL、旧容器或旧数据卷写入。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { checkHost, checkEntry, checkService, suffix, sql } from './mysql.mjs';
export { sql };

export const root = 'http://' + checkHost;
checkEntry();
for (const service of ['web', 'im-platform', 'im-server', 'redis', 'minio']) checkService(service);

export const password = randomUUID().slice(0, 16);
export async function call(path, data, token, method = data ? 'POST' : 'GET') {
  const form = data instanceof FormData;
  const response = await fetch(root + '/api' + path, {
    method,
    headers: { ...(!form && { 'Content-Type': 'application/json' }), ...(token && { accessToken: token }) },
    body: form ? data : data && JSON.stringify(data),
    redirect: 'error',
    signal: AbortSignal.timeout(30000)
  });
  assert.equal(response.status, 200, path);
  const json = await response.json();
  assert.equal(json.code, 200, path + ': ' + json.message);
  return json.data;
}
export async function register(tag) {
  const userName = tag + suffix;
  const nickName = '同学' + tag;
  await call('/register', { userName, nickName, password });
  const { accessToken } = await call('/login', { userName, password, terminal: 0 });
  const { id } = await call('/user/self', null, accessToken);
  assert.ok(Number.isSafeInteger(id) && id > 0);
  return { id, userName, nickName, accessToken, request: (path, data, method) => call(path, data, accessToken, method) };
}
export const add = (user, peer) => user.request('/friend/add?friendId=' + peer.id, {});
export const send = (user, target, content, type = 0) =>
  user.request('/message/' + (target.groupId ? 'group' : 'private') + '/send', {
    ...target,
    type,
    content,
    localId: randomUUID().replaceAll('-', '')
  });

export function appendHistory(a, b, groupId) {
  const pair = [a.id, b.id].sort((x, y) => x - y).join('_');
  // 只向本轮独有的两条测试会话追加历史，之后不再调用这些会话的发号接口。
  sql(`CREATE TEMPORARY TABLE batch(n INT PRIMARY KEY);
     INSERT INTO batch WITH RECURSIVE nums(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM nums WHERE n<100)
     SELECT x.n*101+y.n+1 FROM nums x CROSS JOIN nums y WHERE x.n*101+y.n<10012;
     SET @p=(SELECT MAX(seq_no) FROM im_private_message WHERE conv_key='${pair}');
     SET @g=(SELECT MAX(seq_no) FROM im_group_message WHERE group_id=${groupId});
     INSERT INTO im_private_message(local_id,seq_no,send_id,recv_id,conv_key,content,type,status)
     SELECT CONCAT('priv',n),@p+n,${b.id},${a.id},'${pair}',CONCAT('私批次',n),0,0 FROM batch ORDER BY n;
     INSERT INTO im_group_message(local_id,seq_no,send_id,group_id,content,type)
     SELECT CONCAT('grp',n),@g+n,${b.id},${groupId},CONCAT('群批次',n),0 FROM batch ORDER BY n;`);
}
