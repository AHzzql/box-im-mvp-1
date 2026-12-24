// 仅在本分支独立实例创建样本。拒绝向任意 URL、旧容器或旧数据卷写入。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

export const root = 'http://127.0.0.1:18084';
const project = 'boxim-mvp-1-check';
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
if (!process.argv.includes('--fixtures')) throw Error('运行前确认是独立测试栈，再指定 --fixtures');
assert.equal(docker('port', project + '-web-1', '80/tcp'), '127.0.0.1:18084');
for (const service of ['web', 'im-platform', 'im-server', 'mysql', 'redis', 'minio']) {
  const id = project + '-' + service + '-1';
  assert.equal(docker('inspect', '-f', '{{ index .Config.Labels "com.docker.compose.project" }}', id), project);
  if (['mysql', 'minio', 'redis'].includes(service)) {
    const mounts = docker('inspect', '-f', '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Name}}{{end}}{{end}}', id);
    assert.equal(mounts, project + '_' + service + '-data');
  }
}
export const sql = (input) =>
  execFileSync(
    'docker',
    [
      'exec',
      '-i',
      project + '-mysql-1',
      'sh',
      '-c',
      'MYSQL_PWD="$MYSQL_PASSWORD" exec mysql --default-character-set=utf8mb4 -u "$MYSQL_USER" -N -B --raw im_platform'
    ],
    { input, stdio: 'pipe', encoding: 'utf8', timeout: 60000, maxBuffer: 16 * 1024 * 1024 }
  ).trim();

export const suffix = randomUUID().replaceAll('-', '').slice(0, 9);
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
