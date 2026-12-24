// 在完整的 Git 工作树中运行。受保护的调用链如需调整，必须先核对上游和调整后的行为。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { setImmediate as nextTurn } from 'node:timers/promises';

const baseline = '4bb4c0ff5cd2d13077c9178bb1d285ebb2c9c16d';
const platform = 'im-platform/src/main/java/com/bx/implatform/';
const web = 'im-web/src/';
const app = 'im-uniapp/';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).replaceAll('\r\n', '\n');
const read = (path) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
const upstream = (path) => git('show', baseline + ':' + path);
const paths = [
  'im-client',
  'im-server',
  'im-common',
  'db/im-platform.sql',
  ...[
    'listener',
    'service/impl/GroupMemberServiceImpl.java',
    'service/impl/FileServiceImpl.java'
  ].map((p) => platform + p),
  ...[
    'db',
    'stores/chat.ts',
    'stores/friend.ts',
    'stores/group.ts',
    'utils/request.ts',
    'utils/wssocket.ts',
    'components/common/VirtualScroller.vue'
  ].map((p) => web + p),
  ...['db', 'store/chatStore.js', 'store/friendStore.js', 'common/request.js', 'common/wssocket.js'].map((p) => app + p)
];
for (const p of paths) assert.ok(git('ls-tree', baseline, '--', p), p);
assert.equal(git('diff', '--name-only', baseline, '--', ...paths), '', '核心目录偏离原版');
function block(code, first, after) {
  const start = code.indexOf(first);
  const end = code.indexOf(after, start + first.length);
  assert.ok(start >= 0 && end > start, first);
  return code.slice(start, end);
}
function same(path, first, after) {
  const source = block(read(path), first, after);
  assert.equal(source, block(upstream(path), first, after), path + ': ' + first);
  return source;
}
// 只有下列事务接缝可以变化；移除接缝后逐字比较整个原版服务，而不是豁免整个文件。
for (const kind of ['Private', 'Group']) {
  const path = platform + 'service/impl/' + kind + 'MessageServiceImpl.java';
  const service = read(path);
  const send = block(service, '@Transactional(isolation = Isolation.READ_COMMITTED', '    @Transactional\n');
  const markers = ['validMessage(dto)', 'requests.claim(', 'request.messageId()', 'proxy.saveMessage(message)',
    'request.bind(message.getId())', 'outbox.enqueue(message, sendMessage)'];
  let pos=-1;
  for(const marker of markers) {
    const next=send.indexOf(marker);
    assert.ok(next>pos, marker);
    pos=next;
  }
  assert.match(service, /@RedisLock\(prefixKey = RedisKey\.IM_LOCK_\w+_MESSAGE_SAVE, key = "#message\.\w+", throughTransaction = true\)/);
  assert.equal(service.match(/outbox\.enqueue\(message, sendMessage\)/g).length,2);
  const normalized=service
    .replace(/^import com\.bx\.implatform\.delivery\.\w+;\n/gm,'')
    .replace('import org.springframework.transaction.annotation.Isolation;\n','')
    .replace('    private final MessageOutbox outbox;\n    private final SendRequests requests;\n','')
    .replace('    @Transactional(isolation = Isolation.READ_COMMITTED, rollbackFor = Exception.class)\n','')
    .replace(/        SendRequests\.Reservation request = requests.claim\(session.getUserId\(\), dto\);\n        if \(request.messageId\(\) != null\) {\n            return [^\n]+;\n        }\n/,'')
    .replace('        dto.setReceipt(Boolean.TRUE.equals(dto.getReceipt()));\n','')
    .replace('        request.bind(message.getId());\n','')
    .replaceAll('outbox.enqueue(message, sendMessage);','imClient.send'+kind+'Message(sendMessage);')
    .replace('            updateWrapper.eq(PrivateMessage::getStatus, MessageStatus.PENDING.code());\n','')
    .replace(', throughTransaction = true)',')')
    .replace('        if (!save(message)) {\n            throw new IllegalStateException("消息保存失败");\n        }\n        // 提交后、会话锁释放前更新末条缓存','        save(message);\n        // 记录消息最大id')
    .replace('CommitActions.afterCommit(() -> redisTemplate.opsForValue().set(\n                key, message.getId(), Constant.MAX_OFFLINE_MESSAGE_DAYS, TimeUnit.DAYS));','redisTemplate.opsForValue().set(key, message.getId(), Constant.MAX_OFFLINE_MESSAGE_DAYS, TimeUnit.DAYS);');
  assert.equal(normalized,upstream(path),path);
}
const lockPath = platform + 'aspect/RedisLockAspect.java';
same(lockPath,'@Order(0)','        lock.lock(annotation.waitTime(),annotation.unit());');
assert.equal(read(lockPath).split('private String parseKey')[1],upstream(lockPath).split('private String parseKey')[1]);
assert.match(read(lockPath),/lock\.lock\(annotation.waitTime\(\),annotation.unit\(\)\);[\s\S]*throughTransaction\(\)[\s\S]*afterCompletion\(int status\) \{\s+lock.unlock\(\);[\s\S]*return joinPoint.proceed\(\);[\s\S]*if \(!deferred\) \{\s+lock.unlock\(\);/);
const chat = web + 'components/chat/ChatBox.vue';
const box = app + 'pages/chat/chat-box.vue';
const home = web + 'views/HomeView.vue';
const entry = app + 'App.vue';
const desktopQueue = same(chat, 'const processReqQueue =', 'const sendTextMessage =');
const mobileQueue = same(box, 'async processSendMessage(conv, message, localMessage) {', 'async resetMessages()');
same(home, 'const handlePrivateOfflineMessage =', 'const handlePrivateMessage =');
same(home, 'const pullOfflineMessage =', 'const onReconnectWs');
same(entry, '\t\tpullOfflineMessage() {', '\t\tasync handlePrivateMessage(m)');
assert.equal(read(app + 'store/groupStore.js'), upstream(app + 'store/groupStore.js').replace('\t\t\t\tgroup.rtcInfo = {};\n', ''));
console.log('PASS 原版核心文件、发送队列、本地库、离线合并和补拉路径对照');

// 执行组件中的实际排队方法，控制每个请求的完成时刻，核对不会并发抢发。
for (const phone of [false, true]) {
  const submitted = [];
  const completions = [];
  const send = (message) =>
    new Promise((resolve) => {
      submitted.push(message);
      completions.push(() => resolve(message));
    });
  const state = phone
    ? { reqQueue: [], isSending: false, messageAction: (conv) => conv, $http: (req) => send(req.data) }
    : { reqQueue: { value: [] }, isSending: { value: false }, isPrivate: { value: true }, sendPrivateMessage: send };
  const enqueue = phone
    ? runInNewContext('Object.assign(this,{' + mobileQueue + '}); msg=>this.sendMessageRequest("private",msg)', state)
    : runInNewContext(stripTypeScriptTypes(desktopQueue) + '\nsendMessageRequest', state);
  const batch = [1, 2, 3].map((msg) => enqueue(msg));
  for (let i = 1; i <= 3; i++) {
    assert.deepEqual(submitted, [1, 2, 3].slice(0, i));
    completions.shift()();
    await nextTurn();
  }
  assert.deepEqual(await Promise.all(batch), [1, 2, 3]);

  // 执行原组件的重发入口，不能删掉重建、换标识或绕开排队入口。
  const conversation = {key:'P:2'};
  const retried=[];
  const localUpdates=[];
  const retryState={
    props:{conversation},conversation,
    MESSAGE_TYPE:{TEXT:0},$enums:{MESSAGE_TYPE:{TEXT:0}},
    chatStore:{updateMessage:(key,m)=>localUpdates.push([key,m.localId])},
    buildLocalMessage:(m)=>({...m,status:-1}),
    processSendMessage:(conv,m)=>retried.push([conv.key,m.localId,m.content])
  };
  const retry=phone
    ? runInNewContext('Object.assign(this,{'+block(read(box),'async onResendMessage(message) {','onShowMessageMenu(')+'});m=>this.onResendMessage(m)',retryState)
    : runInNewContext(stripTypeScriptTypes(block(read(chat),'const onResendMessage =','const onCopyMessage ='))+'\nonResendMessage',retryState);
  await retry({type:0,localId:'retry-1',content:'同一条'});
  assert.deepEqual(localUpdates,[['P:2','retry-1']]);
  assert.deepEqual(retried,[['P:2','retry-1','同一条']]);
  // 两端原组件的推送回调：补拉时分开缓冲，空闲时即时分发。
  let receive;
  const direct = [];
  const inbox = {
    wsApi: { onMessage: (fn) => (receive = fn) },
    chatStore: { loading: true },
    groupMessagesBuffer: phone ? [] : { value: [] },
    privateMessagesBuffer: phone ? [] : { value: [] },
    handlePrivateMessage: (m) => direct.push(['private', m]),
    handleGroupMessage: (m) => direct.push(['group', m])
  };
  const callback = block(read(phone ? entry : home), 'wsApi.onMessage(', 'wsApi.onClose(');
  runInNewContext(phone ? callback : stripTypeScriptTypes(callback), inbox);
  receive(3, 'p1');
  receive(4, 'g1');
  assert.deepEqual(direct, []);
  assert.deepEqual(phone ? inbox.privateMessagesBuffer : inbox.privateMessagesBuffer.value, ['p1']);
  assert.deepEqual(phone ? inbox.groupMessagesBuffer : inbox.groupMessagesBuffer.value, ['g1']);
  inbox.chatStore.loading = false;
  receive(3, 'p2');
  receive(4, 'g2');
  assert.deepEqual(direct, [
    ['private', 'p2'],
    ['group', 'g2']
  ]);
  console.log('PASS', phone ? '手机' : '电脑', '串行发送、私群独立缓冲、直接分发');
}
