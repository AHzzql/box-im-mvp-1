// 同脚本分别验证原版与业务裁剪版；不改写响应、客户端存储或推送连接。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { root, register, send, add, password, sql, appendHistory } from './fixture.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const [a, b, c] = await Promise.all(['Lin', 'Su', 'Lu'].map(register));

await add(a, b);
const checkpoint = async (path) => {
  const all = await a.request(path);
  const version = Math.max(...all.map((row) => row.version));
  assert.ok(version > 0, path);
  const query = () => a.request(path + '?version=' + version);
  assert.deepEqual(await query(), []);
  return query;
};
const changedFriends = await checkpoint('/friend/list');
await add(a, c);
assert.equal((await changedFriends()).length, 1);
const otherRoom = await c.request('/group/new', { userIds: [a.id] });
const changedGroups = await checkpoint('/group/list');
const room = await a.request('/group/new', { userIds: [b.id] });
const groupId = room.id;
// 第三人还未获邀；这里检查原版现有的三条业务权限判断。
await assert.rejects(send(b, { recvId: c.id }, '私聊权限检查'), /不是对方好友/);
await assert.rejects(send(c, { groupId }, '群聊权限检查'), /不在群聊/);
await assert.rejects(c.request('/message/group/history', { groupId, seqNos: [1] }), /不在群聊/);
console.log('PASS 非好友不能私聊，非成员不能发送或查询群消息');
const reference = process.argv.includes('--reference');
if (!reference) {
  await assert.rejects(c.request('/group/members/' + groupId), /未加入群聊/);
  await assert.rejects(c.request('/group/members/online/' + groupId), /未加入群聊/);
  await assert.rejects(c.request('/group/invite', { groupId, friendIds: [a.id] }), /未加入群聊/);
}
const changedMembers = await checkpoint('/group/members/' + groupId);
await a.request('/group/invite', { groupId, friendIds: [c.id] });
assert.deepEqual(
  (await changedMembers()).map((m) => m.userId),
  [c.id]
);
if (!reference) {
  const membership = () =>
    sql(
      'SELECT id,created_time,version FROM im_group_member WHERE group_id=' +
        groupId +
        ' AND user_id=' +
        c.id +
        ';SELECT COUNT(*) FROM im_group_message WHERE group_id=' +
        groupId
    );
  const before = membership();
  await a.request('/group/invite', { groupId, friendIds: [c.id, c.id] });
  assert.equal(membership(), before);
  assert.equal((await c.request('/group/members/' + groupId)).length, 3);
  assert.ok(Array.isArray(await c.request('/group/members/online/' + groupId)));
  console.log('PASS 群成员、在线名单及邀请权限；重复邀请不改时间、版本及消息数');
}
const delta = (await changedGroups()).map((g) => g.id);
assert.deepEqual(delta, reference ? [] : [groupId]);
assert.equal(Number(room.version) > 0, !reference);
console.log('PASS 好友、群成员版本增量；已入其他群再建群：群主版本', room.version, '本轮群列表增量', delta.length);

const first = await send(a, { recvId: b.id }, '原版消息');
const status = (id) => sql('SELECT status FROM im_private_message WHERE id=' + Number(id));
assert.equal(status(first.id), '0');
const batch = await b.request('/message/private/loadOfflineMessage?minId=0');
assert.ok(batch.some((m) => m.id === first.id));
assert.equal(status(first.id), '1');
const initial = await send(a, { groupId }, '小组集合');
const early = await b.request('/message/group/loadOfflineMessage?minId=0');
const earlyHistory = await b.request('/message/group/history', { groupId, seqNos: [initial.seqNo] });
const visibility = [early, earlyHistory].map((list) => list.some((row) => row.id === initial.id));
console.log('建群后首条文本：受邀成员补拉/按序号历史', visibility);
if (!reference) assert.deepEqual(visibility, [true, true]);
console.log('PASS 私聊未送达 → 离线补拉后送达');

if (!reference) {
  for (const type of [3, 4, 40, 100]) {
    for (const target of [{ recvId: b.id }, { groupId }]) {
      await assert.rejects(send(a, target, '{}', type), /仅支持文字、图片和文件消息/);
    }
  }
  console.log('PASS 私聊和群聊入口拒绝语音、视频和通话类型');
}
const upload = async (image, avatar = false) => {
  const bytes = image ? readFileSync(new URL('../im-web/public/logo.png', import.meta.url)) : Buffer.from('讨论要点');
  const form = new FormData();
  form.set('file', new Blob([bytes], { type: image ? 'image/png' : 'text/plain' }), image ? '盒子.png' : '提纲.txt');
  const data = await a.request(image ? '/image/upload?isPermanent=' + avatar + '&thumbSize=20' : '/file/upload', form);
  const url = image ? data.originUrl : data;
  assert.equal(new URL(url).origin, root);
  if (!reference) assert.equal((await fetch(url, {redirect:'error'})).status,401);
  const res = await fetch(url, { redirect: 'error', headers:reference ? {} : {accessToken:a.accessToken} });
  assert.equal(res.status,200);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes);
  return image ? data : { url, name: '提纲.txt', size: bytes.length };
};
const profile = await a.request('/user/self');
const avatar = await upload(true, true);
assert.equal(new URL(avatar.thumbUrl).origin, root);
await a.request('/user/update', { ...profile, headImage: avatar.originUrl, headImageThumb: avatar.thumbUrl }, 'PUT');
assert.equal((await a.request('/user/self')).headImage, avatar.originUrl);
assert.equal((await b.request('/friend/list')).find((f) => f.id === a.id).headImage, avatar.thumbUrl);
assert.equal((await b.request('/group/members/' + groupId)).find((m) => m.userId === a.id).headImage, avatar.thumbUrl);
console.log('PASS 头像保存并同步至好友及群成员资料');
for (const type of [1, 2]) {
  const m = await send(a, { recvId: b.id }, JSON.stringify(await upload(type === 1)), type);
  const history = await b.request('/message/private/history', { friendId: a.id, seqNos: [m.seqNo] });
  assert.equal(history[0].content, m.content);
  const g = await send(a, { groupId }, m.content, type);
  const groupHistory = await b.request('/message/group/history', { groupId, seqNos: [g.seqNo] });
  assert.equal(groupHistory[0].content, m.content);
}
console.log('PASS 本地图片与文件上传、消息落库、按序号查询、下载字节一致');

// 另一位群主的资料变更必须在重新打开会话之前就对成员可见。
if (!reference) await send(c, { groupId: otherRoom.id }, '未改名时的群消息');
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true });
const clients = [];
const errors = [];
async function login(user, phone = false) {
  const ctx = await browser.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    locale: 'zh-CN',
    hasTouch: phone,
    isMobile: phone
  });
  const page = await ctx.newPage();
  const paths = [];
  const client = { page, paths, phone, user };
  clients.push(client);
  page.setDefaultTimeout(14000);
  await ctx.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === root || ['blob:', 'data:'].includes(url.protocol)) return route.continue();
    errors.push('外部请求 ' + url.origin + url.pathname);
    return route.abort();
  });
  page.on('pageerror', (e) => {
    console.log('页面异常', phone, e.stack || e.message);
    errors.push(e.message);
  });
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('错误', m.text().slice(0, 122));
  });
  await page.addInitScript(() =>
    window.addEventListener('unhandledrejection', (e) => console.error('rejected', e.reason?.errMsg || e.reason?.message || String(e.reason)))
  );
  page.on('websocket', (ws) => {
    if (ws.url() !== root.replace('http:', 'ws:') + '/im') errors.push('非本机连接');
  });
  page.on('response', (r) => {
    const url = new URL(r.url());
    if (url.pathname.startsWith('/api/')) paths.push(url.pathname + url.search);
    if (r.status() >= 400) errors.push(url.pathname + ' ' + r.status());
  });
  await page.goto(root + (phone ? '/h5/' : '/'));
  const fields = page.locator(phone ? '.login input' : '.el-form input:visible');
  await fields.nth(0).fill(user.userName);
  if (!phone && !reference) {
    assert.equal(await page.locator('.icp, a[href*="beian.miit.gov.cn"]').count(), 0);
    assert.doesNotMatch(await page.locator('body').innerText(), /粤ICP备/);
  }
  await fields.nth(1).fill(password);
  const submit = page.locator('.submit-btn');
  if (phone) await submit.tap();
  else await submit.click();
  await page.locator('.chat-item').first().waitFor();
  return client;
}
async function openChat({ page, phone }, name) {
  const row = page
    .locator('.chat-item')
    .filter({ has: page.getByText(name, { exact: true }) })
    .first();
  if (phone) await row.locator('.mask').tap();
  else await row.click();
  await page.locator(phone ? '.ql-editor' : '.edit-container').waitFor();
}
async function post({ page, phone }, text) {
  const editor = page.locator(phone ? '.ql-editor' : '.edit-container');
  await editor.fill(text);
  if (phone) await page.locator('.btn-send').tap();
  else await editor.press('Enter');
}
const seen = (client, text) =>
  client.page
    .locator(client.phone ? '.chat-wrap' : '.im-chat-scroll')
    .getByText(text, { exact: true })
    .first()
    .waitFor();
async function records({ page, user, phone }) {
  return page.evaluate(
    async (name) => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        return await Promise.all(
          ['friends', 'groups', 'messages', 'conversations'].map(
            (store) =>
              new Promise((resolve, reject) => {
                const request = db.transaction(store).objectStore(store).getAll();
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
              })
          )
        );
      } finally {
        db.close();
      }
    },
    (phone ? 'im-app-' : 'im-web-') + user.id
  );
}
async function persisted(client, check, label) {
  for (let i=0; i<60; i++) {
    const [, , messages, convs] = await records(client);
    const match = check(convs, messages);
    if (match) return match;
    await wait(100);
  }
  assert.fail((client.phone ? '手机：' : '网页：') + label);
}
// 通过原菜单主动删除末条：点击确认后检查实际本地库，不修改页面或存储。
async function deleteLatest(client) {
  const {page,phone} = client;
  const key = '1-' + b.id;
  const device = phone ? '手机' : '网页';
  const previous = await send(b, {recvId:a.id}, device + '可见前条');
  await seen(client, previous.content);
  const tail = await send(b, {recvId:a.id}, device + '主动删除末条');
  await seen(client, tail.content);
  const message = page.locator(phone ? '.chat-wrap' : '.im-chat-scroll').getByText(tail.content, {exact:true}).first();
  if (phone) {
    // 长按只弹菜单，不等同于输入或打开会话，前一条仍应保留未读。
    await persisted(client,convs=>convs.some(v=>v.key===key && v.maxMessageId===tail.id && v.unreadCount===2),
      '删除前应有两条未读');
    // Chromium 触摸输入，保持按下直到原长按菜单出现。
    await message.scrollIntoViewIfNeeded();
    const menu = page.locator('.long-press-menu .menu-item.danger');
    const session = await page.context().newCDPSession(page);
    const hold = async () => {
      const box = await message.boundingBox();
      assert.ok(box);
      await session.send('Input.dispatchTouchEvent', {type:'touchStart',
        touchPoints:[{x:box.x + box.width/2, y:box.y + box.height/2}]});
      try {
        await menu.waitFor();
      } finally {
        await session.send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]});
      }
    };
    try {
      await hold();
      await page.locator('.long-press-menu .menu-mask').tap({position:{x:20,y:80}});
      await menu.waitFor({state:'hidden'});
      await hold();
      await menu.tap();
    } finally {
      await session.detach();
    }
    await page.locator('.popup-modal .btn-confirm').tap();
  } else {
    await message.hover();
    await message.click({button:'right'});
    await page.locator('.right-menu .menu-item').filter({hasText:'删除'}).click();
    await page.locator('.el-message-box').getByText('确定', {exact:true}).click();
  }
  await message.waitFor({state:'hidden'});
  await persisted(client, (convs,rows) =>
    convs.some(v => v.key===key && v.maxMessageId===tail.id && v.maxSeqNo===tail.seqNo &&
      v.lastContent.includes(previous.content) && v.unreadCount===(phone ? 1 : 0)) &&
    rows.some(v => v.convKey===key && v.id===tail.id && v.deleted && v.content==='' && v.seqNo===tail.seqNo),
    '主动删除后未保留序号或摘要未回到上一条');
  console.log('PASS',device,'主动删除末条，原菜单、可见摘要、未读和本地序号一致');
  return tail.id;
}
const position = (client, message, unread) => persisted(client, convs =>
  convs.some(conv => conv.key === '1-'+c.id && conv.ownReadId === message.id && conv.unreadCount === unread),
  '本人读取位置、未读条数未同步 ' + message.id + '/' + unread);
try {
  const web = await login(a);
  const mobile = await login(a, true);
  const peer = await login(b);
  const live = await send(c, { recvId: a.id }, '在线检查');
  for (let n = 0; n < 18 && status(live.id) === '0'; n++) await wait(300);
  assert.equal(status(live.id), '1');
  console.log('PASS 接收方在线、未打开会话，原版监听器回写送达');
  if (!reference) {
    await openChat(web, c.nickName);
    await Promise.all([position(web,live,0),position(mobile,live,0)]);
    assert.equal(status(live.id),'3');
    console.log('PASS 网页打开会话后服务端标记已读，手机同步本人边界，两端都写回本地会话');
  }
  await Promise.all([openChat(web, b.nickName), openChat(mobile, b.nickName), openChat(peer, a.nickName)]);
  if (!reference) {
    for (const {page,phone,paths} of [web,mobile]) {
      await page.locator('.send-image').first().scrollIntoViewIfNeeded();
      await page.waitForFunction(() => {
        const el = document.querySelector('.send-image');
        if (el instanceof HTMLImageElement) return el.src.startsWith('blob:') && el.naturalWidth > 0;
        return el && [...el.querySelectorAll('div,img')].some(n =>
          n.src?.startsWith('blob:') || getComputedStyle(n).backgroundImage.includes('blob:'));
      });
      assert.ok(paths.some(s=>s.startsWith('/api/box-im/image/') && !s.includes('?')));
      assert.ok(paths.some(s=>s.endsWith('?avatar=true')));
      const originalPath = '/api' + new URL(avatar.originUrl).pathname;
      const preview = page.waitForResponse(r=>new URL(r.url()).pathname===originalPath && !new URL(r.url()).search);
      if (phone) await page.locator('.send-image').first().tap();
      else await page.locator('.message-image').first().click();
      assert.equal((await preview).status(),200);
      if (phone) {
        await page.locator('div[style*="z-index: 999;"] uni-swiper').first().tap();
      } else {
        await page.locator('.full-image .image-box img').waitFor();
        await page.keyboard.press('Escape');
      }
      const file = page.locator('.file-name').filter({hasText:'提纲.txt'}).first();
      const waiting = page.waitForEvent('download');
      if (phone) await file.tap(); else await file.click();
      const downloaded = await waiting;
      assert.equal(downloaded.suggestedFilename(), '提纲.txt');
      assert.equal(readFileSync(await downloaded.path(),'utf8'), '讨论要点');
    }
    console.log('PASS 双端鉴权头像请求、缩略图与原图预览、文件点击下载字节');
  }
  await post(web, '电脑发送');
  await Promise.all([seen(peer, '电脑发送'), seen(mobile, '电脑发送')]);
  await post(mobile, '手机发送');
  await Promise.all([seen(web, '手机发送'), seen(peer, '手机发送')]);
  await post(peer, '对方回复');
  await Promise.all([seen(web, '对方回复'), seen(mobile, '对方回复')]);
  for (const client of [web, mobile]) {
    const [friends, groups, messages] = await records(client);
    assert.equal(friends.length, 2);
    assert.equal(groups.length, 2);
    const rows = messages.filter((m) => ['电脑发送', '手机发送', '对方回复'].includes(m.content));
    assert.equal(rows.length, 3);
    assert.equal(new Set(rows.map((r) => r.seqNo)).size, 3);
  }
  console.log('PASS 同账号双端、双向私聊、回推、双端本地库及消息去重');
  if (!reference) {
    const readTo = await deleteLatest(web);
    await persisted(mobile,convs=>convs.some(v=>v.key==='1-'+b.id && v.ownReadId===readTo && !v.unreadCount),
      '等待网页鼠标移入触发的读取确认同步到手机');
    await deleteLatest(mobile);
  }
  const update = await send(a, { groupId }, '继续讨论');
  await Promise.all(
    [web, mobile, peer].map(async (client) => {
      const loaded = await records(client);
      assert.ok(loaded[1].some((g) => g.id === update.groupId));
    })
  );
  await mobile.page.goBack();
  const name = room.showGroupName || room.name;
  await Promise.all([openChat(web, name), openChat(mobile, name), openChat(peer, name)]);
  await post(mobile, '手机群聊');
  await Promise.all([seen(web, '手机群聊'), seen(peer, '手机群聊')]);
  await post(web, '电脑群聊');
  await Promise.all([seen(mobile, '电脑群聊'), seen(peer, '电脑群聊')]);
  console.log('PASS 双端群聊');
  if (!reference) {
    await web.page.locator('.icon-receipt').first().click();
    await post(web,'群回执联调');
    const m = await persisted(mobile,(_,messages)=>messages.find(v=>v.receipt && v.id && v.content.includes('群回执联调')), '手动回执消息');
    for (const user of [b,c]) {
      await user.request('/message/group/readed?groupId='+groupId+'&messageId='+m.id,null,'PUT');
    }
    for (const client of [web,mobile]) {
      await persisted(client,(_,messages)=>messages.some(v=>v.groupId===groupId && v.id===m.id &&
        v.receiptOk && v.readedCount===2), '群回执人数');
    }
    console.log('PASS 手动群回执同步至网页、手机原消息，已读人数与全体已读标记一致');
  }
  for (const client of [web, mobile]) {
    const context = client.page.context();
    const stale = !reference && await send(c,{recvId:a.id},'离线前未读'+Number(client.phone));
    if (stale) await persisted(client,convs=>convs.some(v=>v.key==='1-'+c.id && v.maxMessageId===stale.id && v.unreadCount>0),'离线前未读');
    const online = async () => (await b.request('/user/terminal/online?userIds=' + a.id)).some((row) => row.terminals.includes(Number(client.phone)));
    assert.ok(await online());
    await client.page.close();
    for (let n = 0; n < 50 && (await online()); n++) await wait(100);
    assert.ok(!(await online()), '测试终端已断开');
    if (stale) {
      await a.request('/message/private/readed?friendId='+c.id+'&messageId='+stale.id,null,'PUT');
      if (client.phone) await send(c,{recvId:a.id},'确认范围外的未读');
    }
    const message = await send(b, { recvId: a.id }, '离线恢复' + Number(client.phone));
    const newTitle = '同步资料' + Number(client.phone);
    let removed;
    if (!reference) {
      await c.request('/group/modify', { id: otherRoom.id, name: newTitle }, 'PUT');
      removed = await send(b, { recvId: a.id }, '删除后不应展示' + Number(client.phone));
      await a.request('/message/private/deleteMessage', { chatId: b.id, messageIds: [removed.id] }, 'DELETE');
    }
    const page = await context.newPage();
    const requests = [];
    clients.push({ ...client, page, paths: requests });
    page.on('request', (r) => requests.push(r.url()));
    await page.goto(root + (client.phone ? '/h5/' : '/'));
    await page.locator('.chat-item').filter({ hasText: message.content }).first().waitFor({ timeout: 14000 });
    if (stale) {
      await position({...client,page},stale,Number(client.phone));
      await page.locator('.chat-item').filter({hasText: newTitle}).first().waitFor({timeout: 14000});
      await persisted({...client,page}, (convs, rows) =>
        convs.some(v => v.key === '2-'+otherRoom.id && v.showName === newTitle) &&
        convs.some(v => v.key === '1-'+b.id && v.maxMessageId === removed.id && v.lastContent.includes(message.content)) &&
        rows.some(v => v.convKey === '1-'+b.id && v.id === removed.id && v.deleted),
        '重启后群摘要、已删末条占位及前一条可见摘要');
      assert.equal(await page.locator('.chat-item').filter({hasText:removed.content}).count(), 0);
      console.log('PASS', client.phone ? '手机' : '网页', '成员不打开会话同步群名；删除末条保留游标和上一条可见摘要');
      assert.ok(requests.includes(root+'/api/message/read/positions'));
      console.log('PASS',client.phone?'手机恢复，保留边界之后的未读':'网页恢复，无新消息也能消除过时角标');
    }
    for (const part of ['friend/list', 'group/list', 'message/private/loadOfflineMessage']) {
      const url = requests.find((url) => url.startsWith(root + '/api/' + part + '?'));
      assert.ok(url && Number(new URL(url).searchParams.get(part.includes('message') ? 'minId' : 'version')) > 0, part);
    }
    await page.close();
  }
  console.log('PASS 两端关闭页面重开，持久化版本及增量游标均非零，离线消息可见');

  if (process.argv.includes('--large')) {
    // 老会话末条由原版发送链路写入 Redis，不能只用批量插表代替。
    const low = (await a.request('/group/list')).find((g) => g.id !== groupId);
    await send(c, { recvId: a.id }, '低频私聊前条');
    const quiet = await send(c, { recvId: a.id }, '低频私聊末条');
    await send(c, { groupId: low.id }, '低频群前条');
    const quietGroup = await send(c, { groupId: low.id }, '低频群末条');
    appendHistory(a, b, groupId);
    for (const [kind, last, prefix] of [
      ['private', quiet, '私批次'],
      ['group', quietGroup, '群批次']
    ]) {
      const page = await a.request('/message/' + kind + '/loadOfflineMessage?minId=0');
      assert.equal(page.length, 10001);
      const hot = page.filter((m) => m.content.startsWith(prefix));
      assert.equal(hot.length, 10000);
      assert.equal(hot[0].content, prefix + '13');
      assert.equal(hot.at(-1).content, prefix + '10012');
      assert.equal(page.filter((m) => m.id === last.id).length, 1);
      console.log('PASS', kind, '最新 10000 条 + 低频会话 1 条末消息');
    }
    for (const phone of [false, true]) {
      const fresh = await login(a, phone);
      await fresh.page.locator('.chat-item').filter({ hasText: '低频私聊末条' }).first().waitFor({ timeout: 45000 });
      const [, , rows] = await records(fresh);
      for (const prefix of ['私批次', '群批次']) assert.equal(rows.filter((m) => m.content?.startsWith(prefix)).length, 10000);
      for (const [kind, title, prev] of [
        ['private', c.nickName, '低频私聊前条'],
        ['group', low.showGroupName || low.name, '低频群前条']
      ]) {
        assert.ok(!rows.some((m) => m.content === prev));
        const count = () => fresh.paths.filter((p) => p.startsWith('/api/message/' + kind + '/history')).length;
        const before = count();
        await openChat(fresh, title);
        await seen(fresh, prev);
        assert.ok(count() > before);
        if (phone) await fresh.page.goBack();
      }
      console.log('PASS', phone ? '手机' : '电脑', '两类消息各入库 10000 条，打开低频会话按需取回前条');
      await fresh.page.close();
    }
  }
  assert.deepEqual(errors, []);
} catch (error) {
  console.log(errors.slice(0, 5));
  for (const { page, paths, phone } of clients) {
    if (!page.isClosed()) console.log(phone ? '手机' : '电脑', page.url(), paths.slice(-4), (await page.locator('body').innerText()).slice(-120));
  }
  throw error;
} finally {
  await browser.close();
}
