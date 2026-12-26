// 直接执行两端现有组件和 store 的读取方法，控制完成顺序，不修改部署栈的接口、网络或缓存。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

function section(file, from, to) {
  const text = readFileSync(file,'utf8').replaceAll('\r\n','\n');
  const start = text.indexOf(from);
  const end = text.indexOf(to,start+from.length);
  assert.ok(start>=0 && end>start);
  return text.slice(start,end);
}

function localQueue(mobile) {
  const code = mobile ? section('im-uniapp/store/chatStore.js','const localWrites =','export default defineStore(') :
    stripTypeScriptTypes(section('im-web/src/stores/chat.ts','const localWrites =','export const useChatStore ='));
  return runInNewContext(code + '\nwriteInOrder');
}
for (const mobile of [false,true]) {
  const conversation = {key:'1-9', targetId:9, maxMessageId:10, maxSeqNo:1, unreadCount:1, maxReadedId:5};
  const map = new Map([[conversation.key,conversation]]);
  const saved = [], rows = [], pending = [], warnings = [];
  const db = {
    userId:7,
    saveConversation:c=>saved.push({...c}),
    findPageMessage:async (key,min,max)=>rows.filter(m=>m.seqNo>=min && m.seqNo<=max)
  };
  const env = {
    writeInOrder:localQueue(mobile), getDB:()=>db, toRaw:c=>c, conversationMap:mobile?map:{value:map},
    CONVERSATION_TYPE:{PRIVATE:1,GROUP:2,SYSTEM:3}, MESSAGE_STATUS:{READED:3,RECALL:2}, MESSAGE_TYPE:{TIP_TEXT:21}
  };
  const chatStore = mobile ?
    runInNewContext('({conversationMap,'+section('im-uniapp/store/chatStore.js','async resetUnreadCount(', 'async resetAtMessage(')+'})',env) :
    runInNewContext(stripTypeScriptTypes(section('im-web/src/stores/chat.ts','const resetUnreadCount =','const updateFromFriend ='))+'\n({resetUnreadCount,syncReadPositions})',env);
  const submit = () => new Promise((resolve,reject)=>pending.push({resolve,reject}));
  const component = {
    conversation, props:{conversation},chatStore, getDB:()=>db, $db:db,
    pendingReads:new Set(), isGroup:mobile?false:{value:false}, $http:submit,
    readedPrivateMessage:submit, console:{warn:(...args)=>warnings.push(args)}
  };
  const report = mobile ?
    runInNewContext('Object.assign(this,{'+section('im-uniapp/pages/chat/chat-box.vue','async readedMessage() {','async loadReaded(')+'}); () => this.readedMessage()',component) :
    runInNewContext(stripTypeScriptTypes(section('im-web/src/components/chat/ChatBox.vue','const pendingReads =','const loadReaded ='))+'\nreadedMessage',component);

  const attempt = report();
  await report();
  assert.equal(pending.length,1,'同一确认请求在途时不重复发送');
  assert.equal(conversation.unreadCount,1);
  pending.shift().reject(Error('请求未获确认'));
  await attempt;
  assert.equal(warnings.length,1);
  assert.equal(saved.length,0);
  assert.equal(conversation.unreadCount,1);
  const retry = report();
  // 确认发出后，同一会话又收到一条；主键间隔不代表消息数量。
  rows.push({id:10,seqNo:1}, {id:35,seqNo:2});
  Object.assign(conversation,{maxMessageId:35,maxSeqNo:2,unreadCount:2,atMe:true,lastAtMessageId:35});
  pending.shift().resolve();
  await retry;
  assert.equal(conversation.ownReadId,10);
  assert.equal(conversation.unreadCount,1);
  assert.equal(conversation.maxReadedId,5);
  await chatStore.resetUnreadCount('1-9',9,true);
  assert.ok(conversation.atMe);
  assert.equal(conversation.unreadCount,1);
  await chatStore.resetUnreadCount('1-9',35,true);
  assert.equal(conversation.unreadCount,0);
  assert.equal(conversation.atMe,false);
  assert.equal(saved.length,2);
  // 旧回执在分段查询本地库期间被更新的回执超越。
  Object.assign(conversation,{maxMessageId:1280,maxSeqNo:128,unreadCount:126});
  for (let seqNo=3;seqNo<=128;seqNo++) rows.push({seqNo,id:100+seqNo});
  rows.at(-1).id=1280;
  await chatStore.resetUnreadCount('1-9',105,true);
  assert.equal(conversation.unreadCount,123);
  await Promise.all([chatStore.resetUnreadCount('1-9',110,true),chatStore.resetUnreadCount('1-9',1280,true)]);
  assert.equal(conversation.ownReadId,1280);
  assert.equal(conversation.unreadCount,0);
  assert.equal(saved.at(-1).ownReadId,1280);
  console.log('PASS',mobile?'手机':'网页','请求合并、失败保留、成功重试、异步迟到、跨页未读和 @ 边界、本人/对方进度独立');
  // 同一目标数字也不能把群读取位置应用到系统会话，按批核对时只查询本地仍有未读的会话。
  const system = {key:'3-12',type:3,targetId:12,maxMessageId:1,unreadCount:1};
  const room = {key:'2-12',type:2,targetId:12,maxMessageId:1,maxSeqNo:1,unreadCount:1};
  const list = [conversation,room,system,...Array.from({length:65},(_,k)=>({
    key:'1-'+(k+50),targetId:k+50,type:1,unreadCount:1,maxMessageId:2
  }))];
  list.forEach(c=>map.set(c.key,c));
  const sizes = [];
  const sync = async ({data}) => {
    sizes.push(data.friendIds.length+data.groupIds.length);
    return {friends:Object.fromEntries(data.friendIds.map(id=>[id,2])),groups:{12:1}};
  };
  env.request = sync;
  env.http = sync;
  if (mobile) chatStore.conversations=list;
  else env.conversations={value:list};
  await chatStore.syncReadPositions();
  assert.deepEqual(sizes,[64,2]);
  assert.equal(system.unreadCount,1);
  assert.equal(room.unreadCount,0);
  assert.equal(list.at(-1).ownReadId,2);

  const original = {convKey:room.key,localId:'r1',id:0,receipt:true,readedCount:0};

  db.saveMessage = async () => {};
  const joint = [];
  db.saveConversationAndMessage = async ([conv], [row]) => joint.push([conv.maxMessageId,conv.maxSeqNo,row.id,row.seqNo]);
  env.messages = mobile ? [original] : {value:[original]};
  const updates = mobile ?
    runInNewContext('({conversationMap,messages,' + section('im-uniapp/store/chatStore.js','async updateMessage(', 'async deleteMessage(')+'})',env) :
    runInNewContext(stripTypeScriptTypes(section('im-web/src/stores/chat.ts','const updateMessage =','const deleteMessage ='))+'\n({updateMessage})',env);
  const receipt = {id:71,localId:'r1',receiptOk:true,readedCount:2};
  await updates.updateMessage(room.key,receipt);
  await updates.updateMessage(room.key,{id:71,localId:'r1',seqNo:8,receipt:true,receiptOk:false,readedCount:0});
  await updates.updateMessage(room.key,{...receipt,receiptOk:false,readedCount:1});
  await updates.updateMessage('2-13',{...receipt,readedCount:4});
  assert.deepEqual(joint,[[71,8,71,8]]);
  assert.deepEqual([original.id,original.seqNo,original.readedCount,original.receiptOk],[71,8,2,true]);
  console.log('PASS',mobile?'手机':'网页','分批核对、系统会话隔离，先回执后发送响应、重复与乱序回执');
}

// 网页：在会话与消息的联合写入尚未完成时，外部读取的进度和界面必须仍指向上一条。
{
  const conv = { key: '1-9', maxMessageId: 44, maxSeqNo: 10, unreadCount: 0, lastContent: '原消息' };
  const messages = { value: [] };
  const pending = [];
  const db = { saveConversationAndMessage: ([conversation], [message]) => new Promise((resolve, reject) => {
    pending.push({ conversation, message, resolve, reject });
  }) };
  const insert = runInNewContext(stripTypeScriptTypes(
    section('im-web/src/stores/chat.ts', 'const insertMessage =', 'const updateMessage =')) + '\ninsertMessage', {
    writeInOrder: localQueue(false), conversationMap: {value: new Map([[conv.key, conv]])}, messages, maxSeqNo: {value: 10}, getDB: () => db,
    isActive: () => true, isInBottom: {value: true}, hasMoreNextMessage: {value: false},
    previewContent: m => m.content, nextSnowflakeId: () => 'tip',
    MESSAGE_STATUS: { READED: 3, RECALL: 2 }, MESSAGE_TYPE: { TIP_TIME: 20, TIP_TEXT: 21 }
  });
  const incoming = { id: 51, seqNo: 11, localId: 'p51', sendTime: 1000, content: '新消息', type: 0, status: 0 };
  const first = insert(conv.key, { ...incoming });
  assert.deepEqual([conv.maxMessageId, conv.maxSeqNo, conv.unreadCount, messages.value.length], [44, 10, 0, 0]);
  pending.shift().reject(Error('写入未完成'));
  await assert.rejects(first, /写入未完成/);
  assert.deepEqual([conv.maxMessageId, conv.lastContent, conv.unreadCount, messages.value.length], [44, '原消息', 0, 0]);
  const retry = insert(conv.key, { ...incoming });
  const write = pending.shift();
  assert.deepEqual([write.conversation.maxMessageId, write.message.id, write.message.convKey], [51, 51, conv.key]);
  write.resolve();
  await retry;
  assert.deepEqual([conv.maxMessageId, conv.maxSeqNo, conv.unreadCount, conv.lastContent], [51, 11, 1, '新消息']);
  assert.equal(messages.value.filter(m => m.id === 51).length, 1);
  console.log('PASS 网页：提交前进度不前移，失败保持原摘要，成功重试后只显示一次');
}

// 离线恢复复用真实组件、历史缺口检测和过滤函数。保留删除占位，但不把它计入会话显示或提醒。
for (const mobile of [false, true]) {
  const db = {
    buildConversationKey: (type, id) => type + '-' + id,
    findConversationByKey: async () => undefined,
    saveConversationAndMessage: async (conversations, messages) => {
      db.saved = { conversations, messages };
    }
  };
  const enums = {
    CONVERSATION_TYPE: { PRIVATE: 1, GROUP: 2 }, MESSAGE_STATUS: { READED: 3, RECALL: 2 },
    MESSAGE_TYPE: { TIP_TEXT: 21, RECALL: 10 }
  };
  const previewContent = m => m.content;
  const env = {
    ...enums, $enums: enums, getDB: () => db, $db: db, mine: mobile ? {id: 7} : {value: {id: 7}},
    previewContent, $msgUtil: { previewContent }, loadGroupInfo: id => ({id}), loadFriendInfo: id => ({id}),
    chatStore: { append: conversations => assert.deepEqual(conversations, db.saved.conversations) }
  };
  const methods = mobile ?
    runInNewContext('Object.assign(this,{' +
      section('im-uniapp/App.vue', 'async handlePrivateOfflineMessage(', 'pullPrivateOfflineMessage(minId)') +
      section('im-uniapp/store/chatStore.js', 'filterInvalidMessage(convKey, localMessages) {', 'appendTimeTipMessage(') +
      section('im-uniapp/store/chatStore.js', 'existMissMessage(messages, minSeqNo, maxSeqNo) {', 'clear() {') + '})', env) :
    runInNewContext(stripTypeScriptTypes(
      section('im-web/src/views/HomeView.vue', 'const handlePrivateOfflineMessage =', 'const insertPrivateMessage =') +
      section('im-web/src/stores/chat.ts', 'const existMissMessage =', 'const appendTimeTipMessage =')) +
      '\n({handlePrivateOfflineMessage, handleGroupOfflineMessage, filterInvalidMessage, existMissMessage})', env);
  for (const kind of ['Private', 'Group']) {
    const first = {id: 21, seqNo: 1, sendId: 9, recvId: 7, groupId: 12, type: 0, status: 0, content: '可见',
      sendTime: 1000, sendNickName: '甲', localId: 'msg1'};
    const deleted = {...first, id: 45, seqNo: 2, content: '已删除', sendTime: 3000, localId: 'msg2', deleted: true,
      atUserIds: [7, -1], sendNickName: '乙'};
    for (const visible of [true, false]) {
      const batch = [{ ...first, deleted: !visible }, { ...deleted }];
      db.saved = null;
      await methods['handle' + kind + 'OfflineMessage'](batch);
      const { conversations, messages } = db.saved;
      assert.equal(conversations.length, 1);
      const [c] = conversations;
      assert.deepEqual([c.maxMessageId, c.maxSeqNo], [45, 2]);
      assert.equal(methods.existMissMessage(messages, 1, 2), false);
      assert.deepEqual(Array.from(methods.filterInvalidMessage(c.key, messages), m => m.id), visible ? [21] : []);
      assert.equal(c.lastContent, visible ? '可见' : '');
      assert.equal(c.unreadCount, visible ? 1 : 0);
      if (visible) assert.equal(c.lastSendTime, 1000);
      if (kind === 'Group') {
        assert.deepEqual([c.atMe, c.atAll, c.lastAtMessageId], [false, false, -1]);
        assert.equal(c.sendNickName || '', visible ? '甲' : '');
      }
    }
  }
  console.log('PASS', mobile ? '手机' : '网页', '私群删除占位保留进度、不提示缺失、不产生摘要、未读或 @');
}

// 同一会话：收消息正写入时，另一终端确认旧边界，不能恢复之前的未读。
// 无网络、无服务端操作，只有本地提交由用例控制完成顺序。
for (const mobile of [false,true]) {
  const conv = { key: '1-7', maxMessageId: 5, maxSeqNo: 5, unreadCount: 5, maxReadedId: 0 };
  const map = new Map([[conv.key, conv]]);
  const gate = Promise.withResolvers();
  const rows = [{id:5,seqNo:5}];
  let stored = {...conv};
  const db = {
    saveConversationAndMessage: async ([next], [message]) => {
      await gate.promise;
      rows.push({...message});
      stored = {...next};
    },
    saveConversation: async c => {stored = {...c};},
    findPageMessage: async () => rows
  };
  const env = {
    writeInOrder:localQueue(mobile), getDB:()=>db, toRaw:c=>c, conversationMap:mobile?map:{value:map},
    previewContent:m=>m.content, messageUtil:{previewContent:m=>m.content}, isActive:()=>false,
    MESSAGE_STATUS:{READED:3,RECALL:2}, MESSAGE_TYPE:{TIP_TEXT:21}
  };
  const actions = mobile ?
    runInNewContext('({conversationMap,isActive,' +
      section('im-uniapp/store/chatStore.js','async insertMessage(', 'async deleteMessage(') +
      section('im-uniapp/store/chatStore.js','async readedMessage(', 'async syncReadPositions(')+'})',env) :
    runInNewContext(stripTypeScriptTypes(
      section('im-web/src/stores/chat.ts','const insertMessage =', 'const deleteMessage =') +
      section('im-web/src/stores/chat.ts','const readedMessage =','const syncReadPositions ='))+
      '\n({insertMessage,updateMessage,readedMessage,resetUnreadCount})',env);
  const incoming = {id:6,seqNo:6,sendTime:1,localId:'six',type:0,content:'新消息',status:0};
  const insert = actions.insertMessage(conv.key,incoming);
  const confirm = actions.resetUnreadCount(conv.key,5,true);
  const receipt = actions.readedMessage(conv.key,6);
  gate.resolve();
  await Promise.all([insert,confirm,receipt]);
  for(const c of [conv,stored]){
    assert.deepEqual([c.maxMessageId,c.maxSeqNo,c.unreadCount,c.ownReadId,c.maxReadedId],[6,6,1,5,6]);
  }
  console.log('PASS',mobile?'手机':'网页','在途收消息、本人旧边界与对方回执交错，内存和本地会话进度一致');
}

// 删除当前会话末条时，已有序号不应变成缺口，上一条可见消息、未读与提醒一起更新。
for (const mobile of [false, true]) {
  const previous = {id:15, convKey:'2-5', seqNo:1, sendTime:1000, sendNickName:'甲', localId:'prev', type:0, content:'前一条'};
  const last = {...previous, id:20, seqNo:2, sendTime:2000, sendNickName:'乙', localId:'last', content:'末条', atUserIds:[7,-1]};
  const conv = {key:last.convKey,type:2,maxMessageId:20,maxSeqNo:2,optTime:2000,lastSendTime:2000,lastContent:'末条',sendNickName:'乙',
    unreadCount:2,atAll:true,atMe:true,lastAtMessageId:20};
  const page = [previous,last];
  const list = page.slice();
  const map = new Map([[conv.key, conv]]);
  let stored = {...conv};
  const db = {
    findMessageByLocalId:async key=>page.find(m=>m.localId===key),
    findPageMessage:async (key,min,max)=>page.filter(m=>m.convKey===key && m.seqNo>=min && m.seqNo<=max),
    deleteMessageByLocalId: async key => {page.find(m=>m.localId===key).deleted=true;},
    saveConversation: async c => {stored={...c};},
    saveConversationAndMessage: async ([c],[row]) => {
      assert.equal(c.key, row.convKey);
      stored={...c};
      page[page.findIndex(m=>m.localId===row.localId)]={...row};
    }
  };
  const env = {
    writeInOrder:localQueue(mobile), getDB:()=>db,toRaw:c=>c,conversationMap:mobile?map:{value:map},
    messages:mobile?list:{value:list}, isActive:()=>true,
    previewContent:m=>m.content, messageUtil:{previewContent:m=>m.content},
    MESSAGE_STATUS:{READED:3,RECALL:2}, MESSAGE_TYPE:{TIP_TEXT:21,RECALL:10}
  };
  const actions = mobile ?
    runInNewContext('({conversationMap,isActive,messages,'+
      section('im-uniapp/store/chatStore.js','async deleteMessage(', 'async resetMessages(')+
      section('im-uniapp/store/chatStore.js','filterInvalidMessage(convKey, localMessages) {', 'appendTimeTipMessage(')+'})',env) :
    runInNewContext(stripTypeScriptTypes(
      section('im-web/src/stores/chat.ts','const deleteMessage =', 'const resetMessages =')+
      section('im-web/src/stores/chat.ts','const filterInvalidMessage =','const appendTimeTipMessage ='))+
      '\n({deleteMessage})',env);
  await actions.deleteMessage(conv.key,{...last});
  await actions.deleteMessage(conv.key,{...last});
  assert.deepEqual(list.map(m=>m.id), [15]);
  assert.ok(page[1].deleted && page[1].seqNo===2);
  for(const c of [conv,stored]) {
    assert.deepEqual([c.maxMessageId,c.maxSeqNo,c.lastContent,c.sendNickName,c.unreadCount,c.atMe,c.atAll,c.lastAtMessageId],
      [20,2,'前一条','甲',1,false,false,-1]);
  }
  console.log('PASS',mobile?'手机':'网页','主动删除末条、重复删除、回退摘要、未读与提及同步');
}
