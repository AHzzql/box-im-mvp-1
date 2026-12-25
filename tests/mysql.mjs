// 数据库检查只认独立检查项目的容器及其专用卷，不需要启动两端及对外端口。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const project = 'boxim-mvp-1-check';
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
if (!process.argv.includes('--fixtures')) throw Error('运行前确认是独立测试栈，再指定 --fixtures');
export function checkService(service) {
  const id = project + '-' + service + '-1';
  assert.equal(docker('inspect', '-f', '{{ index .Config.Labels "com.docker.compose.project" }}', id), project);
  if (['mysql', 'minio', 'redis', 'rabbitmq'].includes(service)) {
    const mounts = docker('inspect', '-f', '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Name}}{{end}}{{end}}', id);
    assert.equal(mounts, project + '_' + service + '-data');
  }
}
checkService('mysql');

const mysql = [
  'exec', '-i', project + '-mysql-1', 'sh', '-c',
  'MYSQL_PWD="$MYSQL_PASSWORD" exec mysql --default-character-set=utf8mb4 -u "$MYSQL_USER" -N -B --raw --unbuffered im_platform'
];
export const sql = (input) => execFileSync('docker', mysql, {
  input, stdio: 'pipe', encoding: 'utf8', timeout: 60000, maxBuffer: 16 * 1024 * 1024
}).trim();
// 仅供双连接锁检查，连接相同的已核对容器和卷。
export const openSql = () => spawn('docker', mysql, { windowsHide: true, timeout: 30000 });

export const suffix = randomUUID().replaceAll('-', '').slice(0, 9);
export const checkHost = process.argv.includes('--isolated') ? '127.0.0.1:18085' : '127.0.0.1:18084';
export const checkBroker = () => {
  checkService('rabbitmq');
  for (const [target, hostPort] of [[5672, 15675], [15672, 25675]]) {
    assert.equal(docker('port', project + '-rabbitmq-1', target + '/tcp'), '127.0.0.1:' + hostPort);
  }
};
export const checkEntry = () => assert.equal(docker('port', project + '-web-1', '80/tcp'), checkHost);
