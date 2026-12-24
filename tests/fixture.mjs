// 仅在本分支独立实例创建样本。拒绝向任意 URL、旧容器或旧数据卷写入。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { checkHost, checkEntry, checkService, suffix } from './mysql.mjs';
export { sql } from './mysql.mjs';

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
  return { id, userName, nickName, request: (path, data, method) => call(path, data, accessToken, method) };
}
export const add = (user, peer) => user.request('/friend/add?friendId=' + peer.id, {});
export const send = (user, target, content, type = 0) =>
  user.request('/message/' + (target.groupId ? 'group' : 'private') + '/send', {
    ...target,
    type,
    content,
    localId: randomUUID().replaceAll('-', '')
  });
