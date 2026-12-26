// 仅使用独立检查栈本轮账号，按两端真实的最大群版本增量拉取，不直接修改成员表。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register, add } from './fixture.mjs';

const [owner, b, c] = await Promise.all(['Ga', 'Gb', 'Gc'].map(register));
await add(owner, b);
await add(owner, c);
const room = await owner.request('/group/new', { userIds: [b.id, c.id] });
const groupId = room.id;
// 第二个群有更高的版本，确保按用户的整个群列表推进且不会跨群传播。
await owner.request('/group/new', { userIds: [c.id] });
const modify = (user, fields) => user.request('/group/modify', { id: groupId, ...fields }, 'PUT');
const cursors = new Map();
for (const user of [owner, b, c]) {
  const list = await user.request('/group/list');
  const cursor = Math.max(...list.map(g => g.version));
  assert.ok(cursor > 0);
  cursors.set(user, cursor);
}
async function delta(user, changed = true) {
  const cursor = cursors.get(user);
  const list = await user.request('/group/list?version=' + cursor);
  assert.deepEqual(list.map(g => g.id), changed ? [groupId] : [], user.nickName);
  if (!changed) return;
  assert.ok(list[0].version > cursor);
  cursors.set(user, list[0].version);
  return list[0];
}

await modify(b, { name: '非群主不能改名', remarkGroupName: '我的备注' });
assert.equal((await delta(b)).name, room.name);
await delta(owner, false);
await delta(c, false);
await b.request('/group/dnd', { groupId, isDnd: true }, 'PUT');
await delta(b);
const name = '数据库讨论组';
const updated = await modify(owner, { name });
for (const user of [owner, b, c]) {
  const info = await delta(user);
  assert.equal(info.version, updated.version);
  assert.equal(info.name, name);
  assert.equal(info.showGroupName, user === b ? '我的备注' : name);
  assert.equal(info.isDnd ?? false, user === b);
  await delta(user, false);
}

const notice = '周五讨论';
await modify(owner, { name, notice });
assert.equal((await delta(b)).notice, notice);
assert.equal((await delta(c)).notice, notice);
const personal = await modify(owner, { name, remarkGroupName: '仅群主可见' });
assert.equal(personal.notice, notice);
await delta(b, false);
await delta(c, false);

const form = new FormData();
const logo = readFileSync(new URL('../im-web/public/logo.png', import.meta.url));
form.set('file', new Blob([logo], { type: 'image/png' }), 'logo.png');
const image = await owner.request('/image/upload?isPermanent=false&thumbSize=90', form);
await modify(owner, { name, headImage: image.originUrl, headImageThumb: image.thumbUrl });
assert.equal((await delta(b)).headImageThumb, image.thumbUrl);
assert.equal((await delta(c)).headImage, image.originUrl);

await c.request('/group/quit/' + groupId, null, 'DELETE');
assert.equal((await delta(c)).quit, true);
await modify(owner, { name, notice: '' });
const active = await delta(b);
assert.equal(active.notice, '');
assert.equal(active.headImage, image.originUrl);
assert.equal(active.showGroupName, '我的备注');
await delta(c, false);
console.log('PASS 群名、公告、群头像增量；保留个人备注和免打扰；个人修改、其他群及已退出成员隔离');
