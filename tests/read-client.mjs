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
    getDB:()=>db, toRaw:c=>c, conversationMap:mobile?map:{value:map},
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
  env.messages = mobile ? [original] : {value:[original]};
  const updates = mobile ?
    runInNewContext('({conversationMap,messages,' + section('im-uniapp/store/chatStore.js','async updateMessage(', 'async deleteMessage(')+'})',env) :
    runInNewContext(stripTypeScriptTypes(section('im-web/src/stores/chat.ts','const updateMessage =','const deleteMessage ='))+'\n({updateMessage})',env);
  const receipt = {id:71,localId:'r1',receiptOk:true,readedCount:2};
  await updates.updateMessage(room.key,receipt);
  await updates.updateMessage(room.key,{id:71,localId:'r1',seqNo:8,receipt:true,receiptOk:false,readedCount:0});
  await updates.updateMessage(room.key,{...receipt,receiptOk:false,readedCount:1});
  await updates.updateMessage('2-13',{...receipt,readedCount:4});
  assert.deepEqual([original.id,original.seqNo,original.readedCount,original.receiptOk],[71,8,2,true]);
  console.log('PASS',mobile?'手机':'网页','分批核对、系统会话隔离，先回执后发送响应、重复与乱序回执');
}
