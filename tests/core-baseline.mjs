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
// 统一建表文件直接定义最终结构。核对原版表和字段，约束由 integrity.mjs 核对。
const schemaPath = 'db/im-platform.sql';
const tables = text => new Map([...text.matchAll(/^create table `(\w+)`\s*\(([\s\S]*?)^\) engine/gim)]
  .map(([, table, body]) => [table, [...body.matchAll(/^ +`(\w+)`/gm)].map(m => m[1])]));
const originalTables = tables(upstream(schemaPath));
const currentTables = tables(read(schemaPath));
assert.equal(originalTables.size, 9);
assert.equal(currentTables.size, 12);
for (const [table, columns] of originalTables) {
  assert.deepEqual(currentTables.get(table)?.slice(0, columns.length), columns, table);
}
const paths = [
  'im-client',
  'im-server',
  'im-common',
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
const client = 'im-client/src/main/java/com/bx/imclient/';
const server = 'im-server/src/main/java/com/bx/imserver/';
const mq = 'im-common/src/main/java/com/bx/imcommon/mq/';
const sender = client + 'sender/IMSender.java';
const system = 'im-common/src/main/java/com/bx/imcommon/model/IMSystemMessage.java';
const transportPaths = new Set([
  system, mq+'SystemReceipts.java', server+'netty/processor/SystemMessageProcessor.java',
  'im-common/pom.xml', client + 'IMClient.java', sender, client + 'task/RabbitResultConsumer.java',
  server + 'task/RabbitPushConsumer.java', ...['Private','Group'].map(k=>server+'netty/processor/'+k+'MessageProcessor.java'),
  ...['RedisMQPullTask','ChatRoutes','MessageTransport','RedisListTransport','ChatTransport','RabbitDelivery',
    'RabbitTopology','RabbitTransport'].map(name => mq + name + '.java')
]);
const changed = git('-c','core.safecrlf=false','diff','--name-only',baseline,'--',...paths).trim().split('\n');
const uploadService = platform + 'service/impl/FileServiceImpl.java';
const appRequest = app + 'common/request.js';
assert.equal(read(appRequest), upstream(appRequest).replace('export { uploadRequest };', 'export { uploadRequest, buildHeader, refreshAccessToken };'));
// 精确比对原版上传流程，除文件事务、复用校验、绑定资格和回滚清理外不放宽基线。
assert.equal(read(uploadService),upstream(uploadService)
  .replace("import com.bx.implatform.entity.FileInfo;", "import com.bx.implatform.entity.FileInfo;\nimport com.bx.implatform.media.MediaService;\nimport com.bx.implatform.annotation.RedisLock;\nimport org.springframework.aop.framework.AopContext;\nimport org.springframework.transaction.annotation.Isolation;")
  .replace("    private final FileStorageAPI fileStorageAPI;", "    private final FileStorageAPI fileStorageAPI;\n    private final MediaService media;")
  .replace("    @Override\n    public String uploadFile", "    @Transactional(isolation = Isolation.READ_COMMITTED)\n    @Override\n    public String uploadFile")
  .replace("    @Transactional\n    @Override\n    public UploadImageVO", "    @Transactional(isolation = Isolation.READ_COMMITTED)\n    @Override\n    public UploadImageVO")
  .replace("FileInfo fileInfo = findByMd5(md5, FileType.FILE.code());", "FileInfo fileInfo = ((FileServiceImpl) AopContext.currentProxy()).findByMd5(md5, FileType.FILE.code());")
  .replace("FileInfo fileInfo = findByMd5(md5, FileType.IMAGE.code());", "FileInfo fileInfo = ((FileServiceImpl) AopContext.currentProxy()).findByMd5(md5, FileType.IMAGE.code());")
  .replace("                // 更新上传时间\n", "                media.verify(fileInfo);\n                media.uploaded(fileInfo);\n                // 更新上传时间\n")
  .replace("                // 更新上传时间和持久化标记", "                media.verify(fileInfo);\n                media.uploaded(fileInfo);\n                // 更新上传时间和持久化标记")
  .replace("            // 保存文件\n", "            media.created(url);\n            // 保存文件\n")
  .replace("            if (file.getSize() > thumbSize", "            media.created(vo.getOriginUrl());\n            if (file.getSize() > thumbSize")
  .replace("                // 保存文件信息\n", "                media.created(vo.getThumbUrl());\n                // 保存文件信息\n")
  .replace("                // 保存文件信息,由于缩略图不允许删除，此时原图也不允许删除\n                saveImageFileInfo(file, md5, vo.getOriginUrl(), vo.getThumbUrl(), true);", "                // 原缩略图共用对象，已绑定消息由外键保护；未被引用的临时上传按同一策略回收。\n                saveImageFileInfo(file, md5, vo.getOriginUrl(), vo.getThumbUrl(), isPermanent);")
  .replace("    private FileInfo findByMd5", "    @RedisLock(prefixKey = \"im:lock:upload\", key = \"#md5\", throughTransaction = true)\n    public FileInfo findByMd5")
  .replace("        wrapper.last(\"limit 1\");", "        wrapper.ne(FileInfo::getLifecycle, \"DELETING\");\n        wrapper.last(\"limit 1 FOR UPDATE\");")
  .replace("        fileInfo.setIsPermanent(isPermanent);\n        fileInfo.setUploadTime(new Date());\n        this.save(fileInfo);", "        fileInfo.setIsPermanent(isPermanent);\n        fileInfo.setUploadTime(new Date());\n        fileInfo.setLifecycle(\"ACTIVE\");\n        this.save(fileInfo);\n        media.uploaded(fileInfo);")
  .replace("        fileInfo.setIsPermanent(false);\n        fileInfo.setUploadTime(new Date());\n        this.save(fileInfo);", "        fileInfo.setIsPermanent(false);\n        fileInfo.setUploadTime(new Date());\n        fileInfo.setLifecycle(\"ACTIVE\");\n        this.save(fileInfo);\n        media.uploaded(fileInfo);"),uploadService);
// 两端仅归一化读取确认、迟到帧与联合提交位置。排序、分页与补拉继续逐行比较。
const stores = [web+'stores/chat.ts', app+'store/chatStore.js'];
for (const path of stores) {
  const phone = path.startsWith(app);
  const original = upstream(path);
  // 只剥离本地同会话写入保护，原来的消息查找、去重、回执和窗口处理仍逐行核对。
  const step = phone ? '\t' : '  ';
  const pad = step.repeat(phone ? 3 : 2);
  const map = phone ? 'this.conversationMap' : 'conversationMap.value';
  let code = read(path);
  const queue = block(code, 'const localWrites =', phone ? 'export default defineStore(' : 'export const useChatStore =');
  assert.match(queue,/new WeakMap[\s\S]*previous\.then\(run, run\)[\s\S]*localWrites\.delete\(conv\)/);
  code = code.replace(queue, '');
  for (const name of ['insertMessage', 'updateMessage', 'readedMessage', 'resetUnreadCount']) {
    const marker = phone ? '\t\tasync '+name+'(' : '  const '+name+' = async (';
    const method = block(code, marker, phone ? '\n\t\t},' : '\n  };');
    const header = pad+'return writeInOrder('+map+', convKey, async (conv) => {\n';
    const body = block(method, header, '\n'+pad+'});').slice(header.length);
    const lookup = pad+'const conv = '+map+'.get(convKey)'+(!phone && ['insertMessage','updateMessage'].includes(name) ? '!' : '')+';\n';
    code = code.replace(header+body+'\n'+pad+'});', lookup + body.split('\n').map(l=>l.slice(step.length)).join('\n'));
  }
  const endMethod = phone ? '\n\t\t},' : '\n  };';
  // 删除已确认的消息必须与会话摘要共同落库；未发送的本地记录保留原路径。
  const del = phone ? '\t\tasync deleteMessage(' : '  const deleteMessage =';
  const oldDelete = block(original, del, endMethod);
  const currentDelete = block(code, del, endMethod);
  const oldUI = block(oldDelete, pad+'if ('+(phone?'this.':'')+'isActive(',pad+'// 清空lastContent');
  const display = oldUI.trimEnd().split('\n').map(line=>step+line).join('\n');
  assert.ok(currentDelete.endsWith(display+'\n'+pad+'});'));
  assert.match(currentDelete,/writeInOrder\([\s\S]*findPageMessage\([\s\S]*saved\.deleted[\s\S]*deleted: true[\s\S]*saveConversationAndMessage\([\s\S]*Object\.assign\(conv, change\);[\s\S]*deleteMessageByLocalId/);
  code = code.replace(currentDelete,oldDelete)
    .replace(pad+'if (message.deleted) return;\n'+pad+'// 迟到的群回执', pad+'// 迟到的群回执');
  const oldAck = block(original, pad+'// 通过属性拷贝的方式对字段更新',endMethod);
  const ack = block(code, pad+'// 发送成功时连同原占位消息一起提交进度',endMethod);
  assert.match(ack,/m\.id && m\.seqNo[\s\S]*saveConversationAndMessage\([\s\S]*conv\.maxMessageId = maxMessageId;[\s\S]*conv\.maxSeqNo = maxSeqNo;[\s\S]*else [\s\S]*saveMessage\([\s\S]*Object\.assign\(message, m\);$/);
  code = code.replace(ack, oldAck);
  const first = phone ? '\t\tasync resetUnreadCount(' : '  const resetUnreadCount =';
  const after = phone ? '\t\tasync resetAtMessage(' : '  const updateFromFriend =';
  const actions = block(code, first, after);
  assert.match(actions, /ownReadId[\s\S]*findPageMessage[\s\S]*saveConversation[\s\S]*syncReadPositions/);
  assert.ok(!/loadOfflineMessage|historyMessage|saveMessage\(/.test(actions));
  const deeper = pad+step;
  const normalized = code.replace(actions,block(original,first,after))
    .replace((phone ? '\t\t' : '  ')+'// 本人进度和对方回执 maxReadedId 相互独立。旧确认只能消去边界以内的未读。\n','')
    .replace('    syncReadPositions,\n','')
    .replace("import request from '@/utils/request';\n",'')
    .replace('\t\t\tif (!conv) return;\n\t\t\tmessageId = messageId || conv.maxMessageId;', '\t\t\tmessageId = messageId || conv.maxMessageId;')
    .replace(pad+'if (!m.selfSend && m.id && m.id <= (conv.ownReadId || 0) && m.status != MESSAGE_STATUS.RECALL) {\n'+
      deeper+'m.status = MESSAGE_STATUS.READED;\n'+pad+'}\n','')
    .replace('!message.selfSend && message.id > (conv.ownReadId || 0) && message.status != MESSAGE_STATUS.READED',
      '!message.selfSend && message.status != MESSAGE_STATUS.READED')
    .replace(pad+'// 推送可能比本次发送的响应更早到达。只合并同一条回执，不覆盖响应中的序号和状态。\n'+
      pad+'if (m.seqNo && m.receipt && message.id && message.id == m.id && message.readedCount) {\n'+
      deeper+'m.readedCount = Math.max(message.readedCount, m.readedCount || 0);\n'+
      deeper+'m.receiptOk = message.receiptOk || m.receiptOk;\n'+pad+'}\n','')
    .replace(pad+'// 迟到的群回执不能覆盖更新的统计，也不能命中其他会话的同名消息。\n'+
      pad+'if (m.readedCount != null && m.receiptOk != null && !m.seqNo) {\n'+
      deeper+'if (message.convKey !== convKey || (m.id && message.id && message.id != m.id)) return;\n'+
      deeper+'if ((message.readedCount || 0) > m.readedCount || (message.receiptOk && !m.receiptOk)) return;\n'+pad+'}\n','');
  // 对照上游仅移动原联合提交点，保留原字段计算、时间提示、滑动窗口和内存裁剪。
  const before = phone ? '\t\tasync insertMessage(' : '  const insertMessage =';
  const end = phone ? '\t\tasync updateMessage(' : '  const updateMessage =';
  const insert = block(original, before, end);
  const oldTime = block(insert, pad+'if (!conv.lastTimeTip', pad+'// 如果是当前打开的会话窗口');
  const tip = block(oldTime, deeper+'if (', pad+'}\n'+pad+'// 标记所属会话')
    .split('\n').map(line=>line.slice(deeper.length-pad.length)).join('\n').replace('if (','if (showTime && ');
  const time = phone ? 'm.sendTime' : 'Number(m.sendTime)';
  const args = phone ? '[{ ...toRaw(conv), ...change }], [toRaw(m)]' : '[{ ...conv, ...change }], [m]';
  const expected = insert
    .replace(deeper+'await getDB().saveConversation(toRaw(conv));\n','')
    .replace('conv.unreadCount++;','conv.unreadCount = conv.unreadCount + 1;')
    .replace(/^([ \t]*)conv\.(\w+) = /gm,'$1change.$2 = ')
    .replace('change.lastContent =', '// 先准备本条消息带来的变化，事务提交前不推进同步进度或更新界面。\n' +
      pad+'const change'+(phone?'':': Partial<Conversation>')+' = {};\n'+pad+'change.lastContent =')
    .replace(pad+'await getDB().saveConversationAndMessage('+(phone?'[toRaw(conv)], [toRaw(m)])':'[conv], [m]);')+'\n','')
    .replace(oldTime.replace('conv.lastTimeTip =','change.lastTimeTip ='),
      pad+'const showTime = !conv.lastTimeTip || conv.lastTimeTip < '+time+' - 600 * 1000;\n' +
      pad+'if (showTime) change.lastTimeTip = '+time+';\n'+pad+'m.convKey = conv.key;\n' +
      pad+'await getDB().saveConversationAndMessage('+args+');\n'+pad+'if ('+map+'.get(convKey) !== conv) return;\n'+pad+'Object.assign(conv, change);\n'+tip);
  assert.equal(block(normalized,before,end),expected,path+': insertMessage');
  assert.equal(normalized.replace(expected,insert),original,path);
}
assert.deepEqual(changed.filter(p=>p && !stores.includes(p) && p!==appRequest && p!==uploadService && !transportPaths.has(p)), [], '核心目录有未授权改动');
assert.equal(read(mq+'RedisMQPullTask.java')
  .replace("import org.springframework.context.event.ContextClosedEvent;\nimport org.springframework.context.event.EventListener;\n",'')
  .replace("    private volatile boolean stopping;\n\n    // 停止领取新批次；共享线程池中已排期的轮询可能晚于 Redis 连接关闭才执行。\n    @EventListener(ContextClosedEvent.class)\n    public void stopPolling() {\n        stopping = true;\n    }\n\n",'')
  .replace("                    if (stopping || EXECUTOR.isShutdown()) return;\n",'')
  .replace('if (!stopping && !EXECUTOR.isShutdown())', 'if (!EXECUTOR.isShutdown())')
  .replace('if (!stopping) EXECUTOR.schedule(this, 10, TimeUnit.SECONDS);', 'EXECUTOR.schedule(this, 10, TimeUnit.SECONDS);')
  .replace('    @Autowired\n    private ChatRoutes routes;\n\n','')
  .replace('            if (routes.usesRabbit(queue)) {\n                return;\n            }\n',''),
  upstream(mq+'RedisMQPullTask.java'));
assert.equal(read(client+'IMClient.java').replace(/    \/\*\* 供事务发件箱使用[^\n]+\n[\s\S]*?\n    }\n\n(?=    \/\*\*\n     \* 批量发送私聊消息)/,''),upstream(client+'IMClient.java'));
// 系统推送只允许增加事件标识和切换出队/入队，原接收者分组、离线回调与异步分类不得变化。
assert.equal(read(system)
  .replace('显式接收者id列表。开源版按列表查询在线路由，空列表不会广播。','接收者id列表，为空表示向所有在线用户广播')
  .replace(/    \/\*\*\n     \* RabbitMQ 下同一系统事件[^\n]+\n     \* [^\n]+\n     \*\/\n    private String eventId;\n\n/,''),upstream(system));
const systemSend = source => block(source,'public <T> void sendSystemMessage','public <T> void sendPrivateMessage');
assert.equal(systemSend(read(sender))
  .replace('        String eventId = message.getEventId() == null ? UUID.randomUUID().toString() : message.getEventId();\n','')
  .replace('transport.publish(IMRedisKey.IM_MESSAGE_SYSTEM_QUEUE, entry.getKey().toString(), recvInfo, eventId);',
    'String key = String.join(":", IMRedisKey.IM_MESSAGE_SYSTEM_QUEUE, entry.getKey().toString());\n            redisMQTemplate.opsForList().rightPush(key, recvInfo);'),
  systemSend(upstream(sender)));
const systemProcessor = server+'netty/processor/SystemMessageProcessor.java';
assert.equal(block(read(systemProcessor),'log.info("接收到系统消息','        return CompletableFuture.allOf('),
  block(upstream(systemProcessor),'log.info("接收到系统消息','        sendResult(recvInfo, noChannelReceivers'));
same(systemProcessor,'for (PushTask task : pushTasks) {','        loopFinished.set(true);');
same(systemProcessor,'IMBatchSendResult<Object> result =','                result.setData(recvInfo.getData());');
assert.ok(read(systemProcessor).includes('transport.publish(IMRedisKey.IM_RESULT_SYSTEM_QUEUE'));
assert.equal(read(platform+'task/consumer/UserBannedConsumerTask.java'),upstream(platform+'task/consumer/UserBannedConsumerTask.java'));
for(const name of ['GroupBannedConsumerTask','GroupUnbanConsumerTask']) {
  const file=platform+'task/consumer/'+name+'.java';
  assert.equal(read(file),git('show','ae001e75:'+file),'保留群管理命令原入口、提示消息和事务发件箱');
}
console.log('PASS 系统消息分组、离线结果、通道写入和异步分类与原版一致；保留上下线、强退、封禁链路');
same(sender,'public Map<Long, List<IMTerminalType>> getOnlineTerminal','    /** 封装私聊');
for(const kind of ['Private','Group']) {
  const processor = server+'netty/processor/'+kind+'MessageProcessor.java';
  // 直接比较原版路由分组、发送方其他终端、离线回调、通道查找和实际写入、异步结果分类。
  const route = 'List<Long> recvIds = message.getRecvIds();';
  const getRouteBody = (source) => block(source.slice(source.indexOf(kind==='Private' ? 'void sendBatchPrivateMessage' : 'void sendGroupMessage')),
    route,'listenerMulticaster.multicast(IMListenerType.'+kind.toUpperCase()+'_MESSAGE, List.of(result));');
  assert.equal(getRouteBody(read(sender)).replaceAll('message.getData(), eventId);','message.getData());'),getRouteBody(upstream(sender)));
  assert.equal(block(read(processor),'IMUserInfo sender = recvInfo.getSender();','        return CompletableFuture.allOf('),
    block(upstream(processor),'IMUserInfo sender = recvInfo.getSender();','        sendResult(recvInfo, noChannelReceivers'));
  same(processor,'for (PushTask task : pushTasks) {','        loopFinished.set(true);');
  same(processor,'IMBatchSendResult<Object> result =','                result.setData(recvInfo.getData());');
  assert.match(read(processor),/return CompletableFuture.allOf\([\s\S]*listenPushResults\([\s\S]*written.thenCompose\(/);
  assert.ok(read(processor).includes('transport.publish(IMRedisKey.IM_RESULT_'+kind.toUpperCase()+'_QUEUE'));
  assert.ok(read(sender).includes('transport.publish(IMRedisKey.IM_MESSAGE_'+kind.toUpperCase()+'_QUEUE'));
}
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
// 只撤销本轮的查询差异后逐行对照。主查询、历史条件优先级、删除和入群判定仍与原版比较。
// 仅替回已读方法和可选群回执统计；入群条件、原查询和其余事务链仍做全文比较。
function normalizeReads(service,kind,path) {
  const original = upstream(path);
  const group = kind === 'Group';
  const end = '    @Override\n    public '+(group ? 'List<GroupMessageVO> loadHistoryMessage' : 'Long getMaxReadedId');
  const method = block(service,'    @Override\n    @RedisLock(prefixKey = RedisKey.IM_LOCK_'+kind.toUpperCase()+'_READ', end);
  assert.match(method,/MessageType.READED.code\(\)[\s\S]*msgInfo.setId\(messageId\)[\s\S]*MessageType.RECEIPT.code\(\)/);
  let result = service.replace(method,block(original,'    @Override\n    public void readedMessage',end));
  if (!group) {
    assert.match(method,/getId, lastMaxReadedId\);\s*updateWrapper.le\(PrivateMessage::getId, messageId\);[\s\S]*CommitActions.afterCommit/);
    return result;
  }
  assert.match(method,/requireVisibleMessage[\s\S]*while \(maxReadedId < messageId\)[\s\S]*orderByAsc\(GroupMessage::getId\)/);
  result = result.replace(block(service,'    // 回执页只抓取一次','    private void validMessage'),
    block(original,'    private List<Long> getReadedUserIds','    private void validMessage'))
    .replaceAll('ReceiptReaders readers = null;', 'Map<Object, Object> maxIdMap = null;');
  for (const pad of [' '.repeat(20),' '.repeat(16)]) {
    result = result.replace(pad+'if (readers == null) readers = receiptReaders(m.getGroupId(), key);\n'+pad+'readers.fill(m, vo);',
      pad+'if (Objects.isNull(maxIdMap)) {\n'+pad+'    maxIdMap = redisTemplate.opsForHash().entries(key);\n'+pad+'}\n'+
      pad+'int count = getReadedUserIds(maxIdMap, m.getId(), m.getSendId()).size();\n'+pad+'vo.setReadedCount(count);');
  }
  return result;
}
function normalizeLookups(source,kind,path) {
  const original = upstream(path);
  const privateChat = kind === 'Private';
  const column = privateChat ? 'conv_key' : 'group_id';
  const message = kind+'Message';
  const middle = '        List<Long> maxMessageIds = OfflineMessageHeads.resolve(getBaseMapper(), "' + column + '", conversations,\n' +
    '                redisTemplate.opsForValue().multiGet(keys), minId, messages.get(0).getId(), minDate);\n';
  const old = block(original,'        List<Object> maxMessageIds = redisTemplate.opsForValue().multiGet(keys);','        if (maxMessageIds.isEmpty())');
  assert.ok(source.includes(middle), '保留批量读缓存并限制在原主查询的上下界');
  const filter = '        wrapper.ge('+message+'::getSendTime, minDate);\n';
  const scoped = '        wrapper.in('+message+'::'+(privateChat?'getConvKey':'getGroupId')+', conversations);\n';
  let result = source.replace(middle,old)
    .replace('messages, Long minId, Date minDate) {','messages, Long minId) {')
    .replace(/(messages = appendLastMessageInConversation\([^\n]+), minDate\);/,'$1);')
    .replace(filter+scoped,'        Date minDate = DateUtils.addDays(new Date(), Math.toIntExact(-Constant.MAX_OFFLINE_MESSAGE_DAYS));\n'+filter);
  if (privateChat) {
    assert.ok(result.includes('@Value("${im.offline.private-upper-bound:false}")'));
    assert.ok(result.includes('if (privateOfflineUpperBound && minId > 0) {'));
    return result.replace('// 与历史查询使用相同的离线时间窗口','// 只能拉取最近1个月的消息')
      .replace('import org.springframework.beans.factory.annotation.Value;\n', '')
      .replace('    @Value("${im.offline.private-upper-bound:false}")\n    private boolean privateOfflineUpperBound;\n\n', '')
      .replace('        // 低频会话可跳过尾部无关消息。上界与主查询共用快照，不作为新的同步进度。\n' +
        '        if (privateOfflineUpperBound && minId > 0) {\n' +
        '            wrapper.apply("""\n' +
        '                    id <= GREATEST(\n' +
        '                        IFNULL((SELECT MAX(id) FROM im_private_message WHERE recv_id = {0} AND id > {1}), 0),\n' +
        '                        IFNULL((SELECT MAX(id) FROM im_private_message WHERE send_id = {0} AND id > {1}), 0))\n' +
        '                    """, session.getUserId(), minId);\n' +
        '        }\n', '')
      .replace('        List<String> conversations = fIds.stream().map(id -> ConvUtil.buildConvKey(session.getUserId(), id)).toList();\n','');
  }
  return result
    .replace('        List<Long> conversations = new ArrayList<>(groupIds);\n        List<String> keys = conversations.stream()', '        List<String> keys = groupIds.stream()')
    .replace('            // 时间下界缓存只缩小主键范围，不能替代与历史查询一致的实际时间校验。\n            wrapper.ge(GroupMessage::getSendTime, minDate);\n','')
    .replace('wrapper.lt(GroupMessage::getSendTime, minDate);','wrapper.le(GroupMessage::getSendTime, minDate);')
    .replace('        Map<Object, Object> maxIdMap = null;\n        List<GroupMessageVO> vos', '        Map<Object, Object> maxIdMap = redisTemplate.opsForHash().entries(key);\n        List<GroupMessageVO> vos')
    .replace('                if (Objects.isNull(maxIdMap)) {\n                    maxIdMap = redisTemplate.opsForHash().entries(key);\n                }\n                int count', '                int count');
}
// 连同已有事务接缝一起还原并严格比较整个原版服务。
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
  assert.match(service,/requests\.claim\([\s\S]*?request\.messageId\(\) != null[\s\S]*?message\.setFileId\(media.bindMessage\([\s\S]*?proxy\.saveMessage\(message\)/);
  const normalized=normalizeLookups(normalizeReads(service,kind,path),kind,path)
    .replace('import com.bx.implatform.media.MediaService;\n','')
    .replace('    private final MediaService media;\n','')
    .replace('        message.setFileId(media.bindMessage(session.getUserId(), dto.getType(), dto.getContent()));\n','')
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
// 发布与写回分开。已确认的事件不能因为数据库状态更新重试而再次进入网络发送。
const relay = read(platform+'delivery/OutboxRelay.java');
const delivery = block(relay,'private boolean deliver(', 'private boolean dispatch(');
assert.equal(relay.match(/dispatch\(work\)/g)?.length,1);
assert.match(delivery, /published = dispatch\(work\);\s*} catch \(Exception ex\)/);
assert.ok(delivery.includes('return resultWrites.execute(context -> store.retry(work, ex));'));
assert.match(delivery, /}\s*return resultWrites\.execute\(context -> store\.finish\(work, published\)\);\s*}\s*$/);
const expiry = block(read(platform+'delivery/OutboxStore.java'),'public void expireLeases()', 'public boolean finish(');
assert.ok(expiry.includes('SELECT id,attempt_id FROM im_message_outbox'));
assert.ok(expiry.includes("WHERE id=? AND status='CLAIMED' AND attempt_id=? AND lease_until<=CURRENT_TIMESTAMP(3)"));
console.log('PASS 发件箱网络发送与状态重试分离，租约回收按主键和尝试标识复核');
const lockPath = platform + 'aspect/RedisLockAspect.java';
same(lockPath,'@Order(0)','        lock.lock(annotation.waitTime(),annotation.unit());');
assert.equal(read(lockPath).split('private String parseKey')[1],upstream(lockPath).split('private String parseKey')[1]);
assert.match(read(lockPath),/lock\.lock\(annotation.waitTime\(\),annotation.unit\(\)\);[\s\S]*throughTransaction\(\)[\s\S]*afterCompletion\(int status\) \{\s+lock.unlock\(\);[\s\S]*return joinPoint.proceed\(\);[\s\S]*if \(!deferred\) \{\s+lock.unlock\(\);/);
const chat = web + 'components/chat/ChatBox.vue';
const box = app + 'pages/chat/chat-box.vue';
const home = web + 'views/HomeView.vue';
const entry = app + 'App.vue';
same(home, 'const handleSystemMessage =', 'const onSwitchFullScreen =');
same(entry, 'handleSystemMessage(msg) {', 'loadFriendInfo(id, callback) {');
const desktopQueue = same(chat, 'const processReqQueue =', 'const sendTextMessage =');
const mobileQueue = same(box, 'async processSendMessage(conv, message, localMessage) {', 'async resetMessages()');
const normalizeOffline = (path, first, after, pad) => {
  const original = block(upstream(path), first, after);
  const time = block(original, pad+'// 会话时间', pad+'// 记录会话最大消息id');
  const cursor = block(original, pad+'// 记录会话最大消息id', pad+(path===home ? '// 未读数量更新' : '// 会话未读加1'));
  const expected = original
    .replaceAll(time+cursor, cursor+pad+'// 删除标记占用原序号，但不产生预览、未读和提醒。\n'+pad+'if (m.deleted) continue;\n'+time)
    .replaceAll('if (m.selfSend || m.status == MESSAGE_STATUS.READED) {\n      // 会话中存在自己发的消息或已读消息，说明自己已经进入过会话\n      conversation.unreadCount = 0;\n    } else if (m.status != MESSAGE_STATUS.RECALL',
      'if (!m.selfSend && m.status == MESSAGE_STATUS.READED) {\n      // 自己发出的消息携带的是对方的读取状态。\n      conversation.unreadCount = 0;\n    } else if (!m.selfSend && m.status != MESSAGE_STATUS.RECALL');
  assert.equal(block(read(path),first,after), expected, first);
};
normalizeOffline(home, 'const handlePrivateOfflineMessage =', 'const handlePrivateMessage =','    ');
normalizeOffline(entry, '\t\tasync handlePrivateOfflineMessage(', '\t\tasync handlePrivateMessage(m)','\t\t\t\t');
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
  // 取实际实时回调使用的写入保护，覆盖重复并发、离线已入库、同会话有序和提交后清理。
  const live = block(read(phone ? entry : home),'let offlineSync',phone ? 'export default {' : 'const router = useRouter();');
  const records = new Map([['offline',{convKey:'P:2',id:9}]]);
  const guard = runInNewContext((phone ? live : stripTypeScriptTypes(live))+'\n({receiveOnce,liveWrites})',{
    getDB:()=>({findMessageByLocalId:async key=>records.get(key)})
  });
  const applied=[];
  const apply=(id,localId)=>guard.receiveOnce('P:2',{id,localId},async()=>{
    await nextTurn();
    applied.push(localId);
    records.set(localId,{convKey:'P:2',id});
  });
  await Promise.all([apply(9,'offline'), apply(10,'a'),apply(10,'a'),apply(11,'b'),apply(10,'a')]);
  assert.deepEqual(applied,['a','b']);
  assert.equal(guard.liveWrites.size,0);
  assert.equal(read(phone ? entry : home).match(/await receiveOnce\(convKey, m, /g).length,4);
  console.log('PASS',phone ? '手机' : '电脑','重发保持标识；实时消息与本地库去重后才触发会话副作用');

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

  // 在真实重连入口阻塞资料请求，再在群消息入库期间交错推入私聊。
  const directory = Promise.withResolvers();
  const groupWrite = Promise.withResolvers();
  const overlap = Promise.withResolvers();
  let committedGroup = 42;
  const pulls = [], order = [];
  const types = { PRIVATE: 1, GROUP: 2 };
  const room = { type: types.GROUP, targetId: 12, showName: '旧名称', headImage: 'old', isTop: true, isDnd: true };
  const group = { id: 12, name: '群名称', showGroupName: '本人群备注', headImageThumb: 'new' };
  const written = [];
  const ctx = {
    findByGroup: id => id === room.targetId ? room : undefined,
    toRaw: c => c, getDB: () => ({ saveConversation: c => written.push(c.targetId) })
  };
  const refresh = phone ?
    runInNewContext('({findByGroup,' + block(read(stores[1]), '\t\tasync updateFromGroup(group) {', '\t\tasync refreshMinSeqNo(') + '})', ctx) :
    runInNewContext(stripTypeScriptTypes(block(read(stores[0]), 'const updateFromGroup =', 'const setLoading =')) +
      '\n({updateFromGroup})', ctx);
  Object.assign(inbox.chatStore, refresh);
  const pull = kind => async id => {
    pulls.push([kind, id]);
    return [kind + '-offline'];
  };
  Object.assign(inbox.chatStore, {
    setLoading(value) { this.loading = value; },
    findMaxMessageId: type => type === types.PRIVATE ? 17 : committedGroup,
    syncReadPositions: async () => order.push('synced')
  });
  Object.assign(inbox, {
    isExit: phone ? false : { value: false }, reconnecting: phone ? true : { value: true },
    CONVERSATION_TYPE: types, $enums: { CONVERSATION_TYPE: types },
    friendStore: { pullFriends: () => directory.promise, refreshOnline() {} },
    groupStore: { groups: [group], pullGroups: async () => [] },
    loadPrivateOfflineMessage: pull('p'), loadGroupOfflineMessage: pull('g'),
    pullPrivateOfflineMessage: pull('p'), pullGroupOfflineMessage: pull('g'),
    handlePrivateOfflineMessage: async rows => order.push(...rows),
    handleGroupOfflineMessage: async rows => order.push(...rows),
    handlePrivateMessage: async m => order.push(m),
    handleGroupMessage: async m => {
      order.push(m);
      if (m === 'g3') await groupWrite.promise;
      if (m === 'g6') {
        await overlap.promise;
        committedGroup = 64;
      }
    },
    console: { log() {} }
  });
  const component = read(phone ? entry : home);
  const original = upstream(phone ? entry : home);
  for (const kind of ['Private', 'Group']) {
    const cursor = 'const max'+kind+'MessageId = chatStore.findMaxMessageId(' +
      (phone ? 'this.$enums.' : '') + 'CONVERSATION_TYPE.'+kind.toUpperCase()+');';
    const request = (phone ? 'this.pull' : 'load') + kind + 'OfflineMessage(max'+kind+'MessageId)';
    for (const part of [cursor, request]) assert.ok(original.includes(part) && component.includes(part), part);
  }
  const reconnect = phone ?
    runInNewContext(live + '\nObject.assign(this,{' +
      block(component, '\t\tasync pullOfflineMessage(', '\t\tasync handlePrivateOfflineMessage(') +
      block(component, '\t\tonReconnectWs() {', '\t\tcloseSplashscreen() {') +
      '}); () => this.onReconnectWs()', inbox) :
    runInNewContext(stripTypeScriptTypes(live + block(component, 'const pullOfflineMessage =', 'const reconnectWs =')) +
      '\nonReconnectWs', inbox);
  const firstSync = reconnect();
  assert.equal(inbox.chatStore.loading, true);
  receive(3, 'p3');
  receive(4, 'g3');
  await nextTurn();
  assert.deepEqual(order, []);
  assert.deepEqual(pulls, []);
  directory.resolve();
  await nextTurn();
  assert.deepEqual(pulls, [['p', 17], ['g', 42]]);
  assert.deepEqual(order, ['p-offline', 'g-offline', 'p1', 'p3', 'g1', 'g3']);
  receive(3, 'p4');
  receive(4, 'g4');
  assert.equal(inbox.chatStore.loading, true);
  assert.equal(order.length, 6);
  groupWrite.resolve();
  await firstSync;
  assert.deepEqual(order, ['p-offline', 'g-offline', 'p1', 'p3', 'g1', 'g3', 'p4', 'g4', 'synced']);
  assert.equal(inbox.chatStore.loading, false);
  assert.deepEqual(written, [12]);
  assert.deepEqual([room.showName, room.headImage, room.isTop, room.isDnd], ['本人群备注', 'new', true, true]);
  receive(3, 'p5');
  assert.equal(order.at(-1), 'p5');
  console.log('PASS', phone ? '手机' : '电脑', '重连先缓冲、分别按原游标拉取、跨私群交错入队排空后恢复直达');

  // 在一次群消息写入尚未提交时再次重连：不可并行拉取，合并为一次补查已提交的位置。
  order.length = pulls.length = 0;
  const nextSync = reconnect();
  receive(4, 'g6');
  await nextTurn();
  assert.deepEqual(order, ['p-offline', 'g-offline', 'g6']);
  reconnect();
  reconnect();
  receive(3, 'p7');
  await nextTurn();
  assert.deepEqual(pulls, [['p', 17], ['g', 42]]);
  assert.equal(inbox.chatStore.loading, true);
  overlap.resolve();
  await nextSync;
  assert.deepEqual(pulls, [['p', 17], ['g', 42], ['p', 17], ['g', 64]]);
  assert.deepEqual(order, ['p-offline', 'g-offline', 'g6', 'p-offline', 'g-offline', 'p7', 'synced']);
  assert.equal(inbox.chatStore.loading, false);
  assert.deepEqual(written, [12], '未变动的群资料不反复落库');
  console.log('PASS', phone ? '手机' : '电脑', '重叠重连合并，按已提交进度补拉；群备注、头像按需更新');

  // 实时写还没提交就重连。写失败后从原游标取回同一条，实时重投不再触发副作用。
  const receiveOnce = runInNewContext('receiveOnce', inbox);
  const local = new Map();
  const blocked = Promise.withResolvers();
  const incoming = { id: 21, localId: 'failed-live', convKey: 'P:2' };
  inbox.getDB = () => ({ findMessageByLocalId: async key => local.get(key) });
  let cursor = 17;
  const recovered = [];
  const applyOne = m => receiveOnce(m.convKey, m, async () => {
    local.set(m.localId, m);
    cursor = m.id;
    recovered.push(m.id);
  });
  inbox.chatStore.findMaxMessageId = type => type === types.PRIVATE ? cursor : committedGroup;
  const from = [];
  const load = async id => {
    from.push(id);
    return id < incoming.id ? [incoming] : [];
  };
  inbox.pullPrivateOfflineMessage = inbox.loadPrivateOfflineMessage = load;
  inbox.handlePrivateOfflineMessage = async rows => {
    for (const m of rows) {
      local.set(m.localId, m);
      cursor = m.id;
      recovered.push(m.id);
    }
  };
  inbox.handlePrivateMessage = applyOne;
  const failed = assert.rejects(receiveOnce(incoming.convKey, incoming, () => blocked.promise), /本地写失败/);
  await nextTurn();
  const recovering = reconnect();
  receive(3, { ...incoming });
  await nextTurn();
  assert.deepEqual(from, [], '有在途写时不得提前读进度');
  assert.equal(inbox.chatStore.loading, true);
  blocked.reject(Error('本地写失败'));
  await Promise.all([failed, recovering]);
  await reconnect();
  assert.deepEqual(from, [17, 21]);
  assert.deepEqual(recovered, [21]);
  assert.equal(inbox.chatStore.loading, false);
  assert.equal(local.size, 1);
  console.log('PASS', phone ? '手机' : '电脑', '重连遇在途写失败：17 补到 21，缓冲重投去重，下轮游标 21');
}
