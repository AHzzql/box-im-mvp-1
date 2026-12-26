<template>
  <div class="home-page" @click="closeAllBox" @contextmenu="closeAllBox">
    <div class="app-container" :class="{ fullscreen: fullScreen }">
      <div class="navi-bar">
        <div class="navi-bar-box">
          <div class="top">
            <div class="avatar" :title="mine.nickName" @click="goSetting">
              <HeadImage :id="mine.id" :name="mine.nickName" :size="42" :url="mine.headImageThumb" />
            </div>
            <nav class="menu">
              <router-link v-slot="{ isActive }" class="link" to="/home/chat">
                <div class="menu-item">
                  <span class="icon iconfont" :class="isActive ? 'icon-tab-chat-fill' : 'icon-tab-chat'" />
                  <span class="label">消息</span>
                  <div v-show="unreadCount > 0" class="unread-text">{{ formatBadge(unreadCount) }}</div>
                </div>
              </router-link>
              <router-link v-slot="{ isActive }" class="link" to="/home/friend">
                <div class="menu-item">
                  <span class="icon iconfont" :class="isActive ? 'icon-tab-contact-fill' : 'icon-tab-contact'" />
                  <span class="label">联系人</span>
                </div>
              </router-link>
              <router-link v-slot="{ isActive }" class="link" to="/home/group">
                <div class="menu-item">
                  <span class="icon iconfont" :class="isActive ? 'icon-tab-group-fill' : 'icon-tab-group'" />
                  <span class="label">群聊</span>
                </div>
              </router-link>
              <router-link v-slot="{ isActive }" class="link" to="/home/setting">
                <div class="menu-item">
                  <span class="icon iconfont" :class="isActive ? 'icon-tab-setting-fill' : 'icon-tab-setting'" />
                  <span class="label">设置</span>
                </div>
              </router-link>
            </nav>
          </div>
          <div class="bottom">
            <div class="bottom-item" title="全屏" @click="onSwitchFullScreen">
              <el-icon><FullScreen /></el-icon>
            </div>
            <div class="bottom-item" title="退出" @click="onLogout">
              <span class="icon iconfont icon-exit" />
            </div>
          </div>
        </div>
      </div>
      <div class="content-box">
        <router-view v-slot="{ Component, route }">
          <keep-alive>
            <component :is="Component" v-if="route.meta.keepAlive" :key="route.name" />
          </keep-alive>
          <component :is="Component" v-if="!route.meta.keepAlive" :key="route.name" />
        </router-view>
      </div>
    </div>
    <UserInfo ref="userInfoRef" />
    <FullImage ref="fullImageRef" />
    <GroupInfo ref="groupInfoRef" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, provide, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { storeToRefs } from 'pinia';
import { ElMessage, ElMessageBox } from 'element-plus';
import { FullScreen } from '@element-plus/icons-vue';
import HeadImage from '@/components/common/HeadImage.vue';
import UserInfo from '@/components/common/UserInfo.vue';
import FullImage from '@/components/common/FullImage.vue';
import GroupInfo from '@/components/group/GroupInfo.vue';
import { loadPrivateOfflineMessage } from '@/api/privateMessage';
import type { PrivateMessageVO } from '@/api/privateMessage/types';
import { loadGroupOfflineMessage } from '@/api/groupMessage';
import type { GroupMessageVO } from '@/api/groupMessage/types';
import type { GroupVO } from '@/api/group/types';
import { initDB, getDB } from '@/db';
import { useChatStore } from '@/stores/chat';
import type { ChatMessage, Conversation, ForceLogoutData } from '@/types';
import type { FriendVO } from '@/api/friend/types';
import { useFriendStore } from '@/stores/friend';
import { useGroupStore } from '@/stores/group';
import { useUserStore } from '@/stores/user';
import { useConfigStore } from '@/stores/config';
import * as auth from '@/utils/auth';
import eventBus, { type EventBusEvents, type FullImagePayload } from '@/utils/eventBus';
import * as wsApi from '@/utils/wssocket';
import { MESSAGE_TYPE, MESSAGE_STATUS, CONVERSATION_TYPE, FORCE_LOGOUT_TYPE } from '@/utils/enums';
import { isNormal, isTip, isAction } from '@/utils/messageType';
import { previewContent, previewTip } from '@/utils/messageUtil';
import { setTitleTip } from '@/utils/title';
import tipAudioUrl from '@/assets/audio/tip.mp3';

// 实时推送与离线补拉可能包含同一记录。先按会话串行检查本地库，再更新未读、摘要和提醒。
let offlineSync: { again: boolean } | undefined;
const liveWrites = new Map<string, Promise<void>>();
const receiveOnce = async (convKey: string, m: ChatMessage, apply: () => Promise<void>) => {
  const previous = liveWrites.get(convKey) || Promise.resolve();
  const write = previous.catch(() => undefined).then(async () => {
    if (m.id && m.localId) {
      const saved = await getDB().findMessageByLocalId(m.localId);
      if (saved?.convKey === convKey && saved.id === m.id) return;
    }
    await apply();
  });
  liveWrites.set(convKey, write);
  try {
    await write;
  } finally {
    if (liveWrites.get(convKey) === write) liveWrites.delete(convKey);
  }
};

const router = useRouter();
const chatStore = useChatStore();
const friendStore = useFriendStore();
const groupStore = useGroupStore();
const userStore = useUserStore();
const configStore = useConfigStore();
const { fullScreen } = storeToRefs(configStore);
const { userInfo } = storeToRefs(userStore);
const mine = computed(() => userInfo.value);
const reconnecting = ref(false);
const isExit = ref(false);
provide('wsReconnecting', reconnecting);
const privateMessagesBuffer = ref<ChatMessage[]>([]);
const groupMessagesBuffer = ref<ChatMessage[]>([]);
let audio: HTMLAudioElement | null = null;
let lastPlayAudioTime = Date.now() - 1000;
const userInfoRef = ref<InstanceType<typeof UserInfo>>();
const fullImageRef = ref<InstanceType<typeof FullImage>>();
const groupInfoRef = ref<InstanceType<typeof GroupInfo>>();

const unreadCount = computed(() => {
  let count = 0;
  chatStore.conversations.forEach((conv) => {
    if (!conv.isDnd) {
      count += conv.unreadCount;
    }
  });
  return count;
});

const formatBadge = (count: number) => (count > 99 ? '99+' : String(count));

const unloadStore = () => {
  friendStore.clear();
  groupStore.clear();
  chatStore.clear();
  userStore.clear();
};

const onExit = () => {
  isExit.value = true;
  unloadStore();
  wsApi.close(3000);
  auth.clearLoginSession(true);
  try {
    getDB().close();
  } catch {
    // DB 未初始化时忽略
  }
  void router.push('/login');
};

const onLogout = async () => {
  try {
    await ElMessageBox.confirm('确定要退出登录吗？', '退出登录', {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      type: 'warning'
    });
    onExit();
  } catch {}
};

const loadFriendInfo = (id: number): FriendVO => {
  const friend = friendStore.findFriend(id);
  if (!friend) {
    return {
      id,
      nickName: '未知用户',
      headImage: '',
      isDnd: false,
      isTop: false
    };
  }
  return friend;
};

const loadGroupInfo = (id: number): GroupVO => {
  const group = groupStore.findGroup(id);
  if (!group) {
    return {
      id,
      name: '未知群聊',
      showGroupName: '未知群聊',
      headImageThumb: '',
      isDnd: false,
      isTop: false
    };
  }
  return group;
};

const playAudioTip = () => {
  // 防止过于密集播放
  if (Date.now() - lastPlayAudioTime > 1000) {
    lastPlayAudioTime = Date.now();
    if (!audio) {
      audio = new Audio();
      audio.src = tipAudioUrl;
    }
    void audio.play();
  }
};

const handlePrivateOfflineMessage = async (messages: PrivateMessageVO[]) => {
  if (!messages?.length) {
    return;
  }
  // 会话信息
  const conversationMap = new Map<number, Conversation>();
  // 离线消息,map结构方便查询
  const messageMap = new Map(messages.map((m) => [m.id, m as ChatMessage]));
  // 处理过程中衍生的需要入库的事消息
  const tmpMessages: ChatMessage[] = [];
  const userId = mine.value.id;
  for (const raw of messages) {
    const m = raw as ChatMessage;
    // 标记这条消息是不是自己发的
    m.selfSend = m.sendId == userId;
    // 好友id
    const friendId = m.selfSend ? m.recvId! : m.sendId!;
    // 标记消息所属会话id
    const convKey = getDB().buildConversationKey(CONVERSATION_TYPE.PRIVATE, friendId);
    m.convKey = convKey;
    // 查询会话
    let conversation = conversationMap.get(friendId);
    if (!conversation) {
      // 查db
      const found = await getDB().findConversationByKey(convKey);
      if (found) {
        conversation = found;
      } else {
        // 创建新会话
        const friend = loadFriendInfo(friendId);
        conversation = {
          key: convKey,
          type: CONVERSATION_TYPE.PRIVATE,
          targetId: friend.id,
          showName: friend.nickName,
          headImage: friend.headImage,
          isDnd: friend.isDnd,
          isTop: friend.isTop,
          lastContent: '',
          lastSendTime: Date.now(),
          optTime: Date.now(),
          unreadCount: 0,
          lastAtMessageId: -1,
          lastTimeTip: 0,
          maxMessageId: 0,
          minSeqNo: 0,
          maxSeqNo: 0,
          maxReadedId: 0
        };
      }
      conversationMap.set(friendId, conversation);
    }
    // 记录会话最大消息id
    conversation.maxMessageId = Math.max(conversation.maxMessageId, m.id ?? 0);
    conversation.maxSeqNo = Math.max(conversation.maxSeqNo, m.seqNo ?? 0);
    // 删除标记占用原序号，但不产生预览、未读和提醒。
    if (m.deleted) continue;
    // 会话时间
    conversation.lastSendTime = Number(m.sendTime);
    conversation.optTime = Number(m.sendTime);
    // 未读数量更新
    if (!m.selfSend && m.status == MESSAGE_STATUS.READED) {
      // 自己发出的消息携带的是对方的读取状态。
      conversation.unreadCount = 0;
    } else if (!m.selfSend && m.status != MESSAGE_STATUS.RECALL && m.type != MESSAGE_TYPE.TIP_TEXT) {
      // 未读加1
      conversation.unreadCount = conversation.unreadCount + 1;
    }
    // 撤回消息
    if (m.type == MESSAGE_TYPE.RECALL) {
      const recallPayload = JSON.parse(m.content as string);
      const recallMessageId = Number(recallPayload.id);
      const recallMessageTip = recallPayload.tip || '';
      // 会话提示语
      conversation.lastContent = previewTip(recallMessageTip);
      conversation.sendNickName = '';
      // 被撤回的消息
      let recallMessage = messageMap.get(recallMessageId);
      if (!recallMessage) {
        recallMessage = await getDB().findMessageById(recallMessageId, convKey);
        if (!recallMessage) {
          continue;
        }
        tmpMessages.push(recallMessage);
      }
      // 把原消息改造成一条提示消息
      recallMessage.status = MESSAGE_STATUS.PENDING;
      recallMessage.content = recallMessageTip;
      recallMessage.type = MESSAGE_TYPE.TIP_TEXT;
    } else if (m.status != MESSAGE_STATUS.RECALL) {
      // 会话列表内容
      conversation.lastContent = previewContent(m);
    }
  }
  // 批量保存会话和消息
  const conversations = Array.from(conversationMap.values());
  await getDB().saveConversationAndMessage(conversations, (messages as ChatMessage[]).concat(tmpMessages));
  chatStore.append(conversations);
};

const handleGroupOfflineMessage = async (messages: GroupMessageVO[]) => {
  if (!messages?.length) {
    return;
  }
  // 会话信息
  const conversationMap = new Map<number, Conversation>();
  // 离线消息,map结构方便查询
  const messageMap = new Map(messages.map((m) => [m.id, m as ChatMessage]));
  // 处理过程中衍生的需要入库的事消息
  const tmpMessages: ChatMessage[] = [];
  const userId = mine.value.id;
  for (const raw of messages) {
    const m = raw as ChatMessage;
    // 标记这条消息是不是自己发的
    m.selfSend = m.sendId == userId;
    const groupId = m.groupId!;
    // 标记消息所属会话id
    const convKey = getDB().buildConversationKey(CONVERSATION_TYPE.GROUP, groupId);
    m.convKey = convKey;
    // 查询会话
    let conversation = conversationMap.get(groupId);
    if (!conversation) {
      // 查db
      conversation = await getDB().findConversationByKey(convKey);
      if (!conversation) {
        // 创建新会话
        const group = loadGroupInfo(groupId);
        conversation = {
          key: convKey,
          type: CONVERSATION_TYPE.GROUP,
          targetId: group.id,
          showName: group.showGroupName,
          headImage: group.headImageThumb,
          isDnd: group.isDnd,
          isTop: group.isTop,
          lastContent: '',
          lastSendTime: Date.now(),
          optTime: Date.now(),
          unreadCount: 0,
          atMe: false,
          atAll: false,
          lastAtMessageId: -1,
          lastTimeTip: 0,
          maxMessageId: 0,
          minSeqNo: 0,
          maxSeqNo: 0,
          maxReadedId: 0
        };
      }
      conversationMap.set(groupId, conversation);
    }
    // 记录会话最大消息id
    conversation.maxMessageId = Math.max(conversation.maxMessageId, m.id ?? 0);
    conversation.maxSeqNo = Math.max(conversation.maxSeqNo, m.seqNo ?? 0);
    // 删除标记占用原序号，但不产生预览、未读和提醒。
    if (m.deleted) continue;
    // 会话时间
    conversation.lastSendTime = Number(m.sendTime);
    conversation.optTime = Number(m.sendTime);
    // 未读数量更新
    if (!m.selfSend && m.status == MESSAGE_STATUS.READED) {
      // 自己发出的消息携带的是对方的读取状态。
      conversation.unreadCount = 0;
    } else if (!m.selfSend && m.status != MESSAGE_STATUS.RECALL && m.type != MESSAGE_TYPE.TIP_TEXT) {
      // 未读加1
      conversation.unreadCount = conversation.unreadCount + 1;
    }
    // 是否有人@我（已读、已撤回的消息不再设置）
    if (!m.selfSend && m.atUserIds && m.status != MESSAGE_STATUS.READED && m.status != MESSAGE_STATUS.RECALL) {
      if (userId != null && m.atUserIds.indexOf(userId) >= 0) {
        conversation.atMe = true;
        if (m.id != null) {
          conversation.lastAtMessageId = m.id;
        }
      }
      if (m.atUserIds.indexOf(-1) >= 0) {
        conversation.atAll = true;
        if (m.id != null) {
          conversation.lastAtMessageId = m.id;
        }
      }
    }
    // 撤回消息
    if (m.type == MESSAGE_TYPE.RECALL) {
      const recallPayload = JSON.parse(m.content as string);
      const recallMessageId = Number(recallPayload.id);
      const recallMessageTip = recallPayload.tip || '';
      // 会话提示语
      conversation.lastContent = previewTip(recallMessageTip);
      conversation.sendNickName = '';
      // 被撤回的消息
      let recallMessage = messageMap.get(recallMessageId);
      if (!recallMessage) {
        recallMessage = await getDB().findMessageById(recallMessageId, convKey);
        if (!recallMessage) {
          continue;
        }
        tmpMessages.push(recallMessage);
      }
      // 撤回的若是@我消息，清除标记
      if (conversation.lastAtMessageId == recallMessageId) {
        conversation.atMe = false;
        conversation.atAll = false;
        conversation.lastAtMessageId = -1;
      }
      // 改造成一条提示消息
      recallMessage.status = MESSAGE_STATUS.PENDING;
      recallMessage.content = recallMessageTip;
      recallMessage.type = MESSAGE_TYPE.TIP_TEXT;
    } else if (m.status != MESSAGE_STATUS.RECALL) {
      // 会话列表内容
      conversation.lastContent = previewContent(m);
      // 其他成员发的消息显示发送昵称
      conversation.sendNickName = m.selfSend ? '' : m.sendNickName;
    }
  }
  const conversations = Array.from(conversationMap.values());
  await getDB().saveConversationAndMessage(conversations, (messages as ChatMessage[]).concat(tmpMessages));
  chatStore.append(conversations);
};

const insertPrivateMessage = async (friend: FriendVO, m: ChatMessage) => {
  const convKey = getDB().buildConversationKey(CONVERSATION_TYPE.PRIVATE, friend.id);
  // 打开会话
  await chatStore.openChat({
    type: CONVERSATION_TYPE.PRIVATE,
    targetId: friend.id,
    showName: friend.nickName,
    headImage: friend.headImage,
    isDnd: friend.isDnd,
    isTop: friend.isTop
  });
  // 插入消息
  await chatStore.insertMessage(convKey, m as ChatMessage);
  // 通知 chat-box 滚动
  if (chatStore.isActive(convKey)) {
    eventBus.emit('newMessage', m);
  }
  if (!friend.isDnd && !m.selfSend && m.type != null && isNormal(m.type) && m.status != MESSAGE_STATUS.READED) {
    // 播放提示音
    playAudioTip();
  }
};

const insertGroupMessage = async (group: GroupVO, m: ChatMessage) => {
  const convKey = getDB().buildConversationKey(CONVERSATION_TYPE.GROUP, group.id);
  // 打开会话
  await chatStore.openChat({
    type: CONVERSATION_TYPE.GROUP,
    targetId: group.id,
    showName: group.showGroupName,
    headImage: group.headImageThumb,
    isDnd: group.isDnd,
    isTop: group.isTop
  });
  // 插入消息
  await chatStore.insertMessage(convKey, m as ChatMessage);
  // 通知 chat-box 滚动
  if (chatStore.isActive(convKey)) {
    eventBus.emit('newMessage', m);
  }
  // 提示音
  if (!group.isDnd && !m.selfSend && !chatStore.loading && m.type != null && isNormal(m.type) && m.status != MESSAGE_STATUS.READED) {
    // 播放提示音
    playAudioTip();
  }
};

const handlePrivateMessage = async (m: ChatMessage) => {
  // 标记这条消息是不是自己发的
  m.selfSend = m.sendId == mine.value.id;
  // 好友id
  const friendId = m.selfSend ? m.recvId! : m.sendId!;
  // 会话信息
  const convKey = getDB().buildConversationKey(CONVERSATION_TYPE.PRIVATE, friendId);
  // 消息已读处理，清空已读数量
  if (m.type == MESSAGE_TYPE.READED) {
    await chatStore.resetUnreadCount(convKey, m.id, true);
    return;
  }
  // 消息回执处理,更新对方已读位置
  if (m.type == MESSAGE_TYPE.RECEIPT) {
    const messageId = JSON.parse(m.content).id;
    if (messageId > 0) {
      await chatStore.readedMessage(convKey, messageId);
    }
    return;
  }
  // 消息撤回
  if (m.type == MESSAGE_TYPE.RECALL) {
    await receiveOnce(convKey, m, () => chatStore.recallMessage(convKey, m as ChatMessage));
    return;
  }
  // 新增好友
  if (m.type == MESSAGE_TYPE.FRIEND_NEW) {
    await friendStore.addFriend(JSON.parse(m.content as string));
    return;
  }
  // 删除好友
  if (m.type == MESSAGE_TYPE.FRIEND_DEL) {
    await friendStore.removeFriend(friendId);
    return;
  }
  // 好友在线状态
  if (m.type == MESSAGE_TYPE.FRIEND_ONLINE) {
    friendStore.updateOnlineStatus(JSON.parse(m.content as string));
    return;
  }
  // 对好友设置免打扰
  if (m.type == MESSAGE_TYPE.FRIEND_DND) {
    const isDnd = JSON.parse(m.content as string);
    await friendStore.setDnd(friendId, isDnd);
    await chatStore.setDnd(convKey, isDnd);
    return;
  }
  // 对好友设置会话置顶
  if (m.type == MESSAGE_TYPE.FRIEND_TOP) {
    const isTop = JSON.parse(m.content as string);
    await friendStore.setTop(friendId, isTop);
    await chatStore.setTop(convKey, isTop);
    return;
  }
  // 消息插入
  if (m.type != null && (isNormal(m.type) || isTip(m.type) || isAction(m.type))) {
    const friend = loadFriendInfo(friendId);
    await receiveOnce(convKey, m, () => insertPrivateMessage(friend, m));
  }
};

const handleGroupMessage = async (m: ChatMessage) => {
  // 标记这条消息是不是自己发的
  m.selfSend = m.sendId == mine.value.id;
  // 会话信息
  const convKey = getDB().buildConversationKey(CONVERSATION_TYPE.GROUP, m.groupId!);
  // 消息已读处理
  if (m.type == MESSAGE_TYPE.READED) {
    // 我已读对方的消息，清空已读数量
    await chatStore.resetUnreadCount(convKey, m.id, true);
    return;
  }
  // 消息回执处理
  if (m.type == MESSAGE_TYPE.RECEIPT) {
    // 更新消息已读人数
    await chatStore.updateMessage(convKey, {
      ...(m.id && { id: m.id }),
      localId: m.localId,
      readedCount: m.readedCount,
      receiptOk: m.receiptOk
    } as ChatMessage);
    return;
  }
  // 消息撤回
  if (m.type == MESSAGE_TYPE.RECALL) {
    await receiveOnce(convKey, m, () => chatStore.recallMessage(convKey, m as ChatMessage));
    return;
  }
  // 新增群
  if (m.type == MESSAGE_TYPE.GROUP_NEW) {
    await groupStore.addGroup(JSON.parse(m.content as string));
    return;
  }
  // 删除群
  if (m.type == MESSAGE_TYPE.GROUP_DEL) {
    await groupStore.removeGroup(m.groupId);
    return;
  }
  // 对群设置免打扰
  if (m.type == MESSAGE_TYPE.GROUP_DND) {
    const isDnd = JSON.parse(m.content as string);
    await groupStore.setDnd(m.groupId!, isDnd);
    await chatStore.setDnd(convKey, isDnd);
    return;
  }
  // 对群设置会话置顶
  if (m.type == MESSAGE_TYPE.GROUP_TOP) {
    const isTop = JSON.parse(m.content as string);
    await groupStore.setTop(m.groupId!, isTop);
    await chatStore.setTop(convKey, isTop);
    return;
  }
  // 插入群聊消息
  if (m.type != null && (isNormal(m.type) || isTip(m.type) || isAction(m.type))) {
    const group = loadGroupInfo(m.groupId!);
    await receiveOnce(convKey, m, () => insertGroupMessage(group, m));
  }
};

const pullOfflineMessage = async (refresh = false) => {
  // 一次只合并一轮。再次重连时先完成在途写入，再从已提交的位置补拉。
  if (offlineSync) {
    offlineSync.again = true;
    return;
  }
  const sync = { again: false };
  offlineSync = sync;
  const active = () => !isExit.value && offlineSync === sync;
  chatStore.setLoading(true);
  try {
    if (liveWrites.size) await Promise.allSettled(liveWrites.values());
    do {
      if (!active()) return;
      refresh = refresh || sync.again;
      sync.again = false;
      if (refresh) {
        await Promise.all([friendStore.pullFriends(), groupStore.pullGroups()]);
        if (!active()) return;
        void friendStore.refreshOnline();
      }
      refresh = true;
      // 群资料和会话并行初始化；沿用只在名称、头像变化时写库的更新方法。
      for (const group of groupStore.groups) {
        if (!active()) return;
        await chatStore.updateFromGroup(group);
      }
      if (!active()) return;
      const timeStamp = Date.now();
      const maxPrivateMessageId = chatStore.findMaxMessageId(CONVERSATION_TYPE.PRIVATE);
      const maxGroupMessageId = chatStore.findMaxMessageId(CONVERSATION_TYPE.GROUP);
      const messages = await Promise.all([loadPrivateOfflineMessage(maxPrivateMessageId), loadGroupOfflineMessage(maxGroupMessageId)]);
      if (!active()) return;
      if (sync.again) continue;
      await handlePrivateOfflineMessage(messages[0] || []);
      if (!active()) return;
      await handleGroupOfflineMessage(messages[1] || []);
      if (!active()) return;
      // 只移除本批处理成功的前缀。等待另一类消息写入时，新到的消息留到下一批。
      while (!sync.again && (privateMessagesBuffer.value.length || groupMessagesBuffer.value.length)) {
        const privateCount = privateMessagesBuffer.value.length;
        const groupCount = groupMessagesBuffer.value.length;
        for (let i = 0; i < privateCount; i++) {
          await handlePrivateMessage(privateMessagesBuffer.value[i]);
          if (!active()) return;
        }
        privateMessagesBuffer.value.splice(0, privateCount);
        for (let i = 0; i < groupCount; i++) {
          await handleGroupMessage(groupMessagesBuffer.value[i]);
          if (!active()) return;
        }
        groupMessagesBuffer.value.splice(0, groupCount);
      }
      const size = (messages[0]?.length || 0) + (messages[1]?.length || 0);
      console.log('加载离线消息耗时:', Date.now() - timeStamp, ',消息数量:', size);
    } while (sync.again);
    chatStore.setLoading(false);
    chatStore.syncReadPositions().catch((e) => console.warn('核对读取位置失败，保留本地未读', e));
  } catch (e) {
    if (!active()) return;
    console.log(e);
    ElMessage.error('拉取离线消息失败');
    onExit();
  } finally {
    if (offlineSync === sync) offlineSync = undefined;
  }
};

const onReconnectWs = () => {
  reconnecting.value = false;
  return pullOfflineMessage(true);
};

const reconnectWs = () => {
  if (isExit.value) {
    return;
  }
  // 记录标志
  reconnecting.value = true;
  const accessToken = sessionStorage.getItem('accessToken');
  if (!accessToken) {
    onExit();
    return;
  }
  if (!auth.isAccessTokenExpired(accessToken)) {
    wsApi.reconnect(import.meta.env.VITE_APP_WS_URL, accessToken);
    return;
  }
  if (!auth.getRefreshToken()) {
    onExit();
    return;
  }
  auth
    .refreshLogin()
    .then((data) => wsApi.reconnect(import.meta.env.VITE_APP_WS_URL, data.accessToken))
    .catch(() => {
      setTimeout(() => reconnectWs(), 3000);
    });
};

const loadStore = async () => {
  await userStore.loadUser();
  const db = await initDB();
  if (!userStore.userInfo.id) {
    throw new Error('用户信息异常');
  }
  db.open(userStore.userInfo.id);
  // 加载好友要在加载会话前面，否则好友在线状态不显示
  await friendStore.loadFriend();
  await Promise.all([groupStore.loadGroup(), chatStore.loadConversations()]);
};

const initRealtime = () => {
  isExit.value = false;
  const token = sessionStorage.getItem('accessToken') || '';
  // ws初始化
  wsApi.onConnect(() => {
    if (reconnecting.value) {
      onReconnectWs();
    } else {
      // 加载离线消息
      pullOfflineMessage();
    }
  });
  wsApi.onMessage((cmd, data) => {
    const message = data as ChatMessage;
    if (cmd === 2) {
      handleForceLogout(data as ForceLogoutData);
    } else if (cmd === 3) {
      if (chatStore.loading) {
        // 如果正在拉取离线消息，先放进缓存区，等待消息拉取完成再处理，防止消息乱序
        privateMessagesBuffer.value.push(message);
      } else {
        // 插入私聊消息
        void handlePrivateMessage(message);
      }
    } else if (cmd === 4) {
      if (chatStore.loading) {
        // 如果正在拉取离线消息，先放进缓存区，等待消息拉取完成再处理，防止消息乱序
        groupMessagesBuffer.value.push(message);
      } else {
        // 插入群聊消息
        void handleGroupMessage(message);
      }
    } else if (cmd === 5) {
      // 处理系统消息
      handleSystemMessage(message);
    }
  });
  wsApi.onClose((e) => {
    const event = e as CloseEvent;
    if (event?.code !== 3000) {
      // 断线重连
      reconnectWs();
    }
  });
  wsApi.connect(import.meta.env.VITE_APP_WS_URL, token);
};

const goSetting = () => {
  void router.push('/home/setting');
};

const closeAllBox = () => {
  userInfoRef.value?.close();
  groupInfoRef.value?.close();
};

const onOpenUserInfo = ({ user, pos }: EventBusEvents['openUserInfo']) => {
  // 打开用户卡片
  nextTick(() => userInfoRef.value?.open(user, pos));
};

const onOpenGroupInfo = ({ group, pos }: EventBusEvents['openGroupInfo']) => {
  // 打开群卡片
  nextTick(() => groupInfoRef.value?.open(group, pos));
};

const onOpenFullImage = (payload: FullImagePayload) => {
  // 图片大图：支持单图 url，或 { convKey, url } 会话图库
  nextTick(() => fullImageRef.value?.open(payload));
};

const handleForceLogout = (data: ForceLogoutData) => {
  isExit.value = true;
  wsApi.close(3000);
  if (data.type === FORCE_LOGOUT_TYPE.BANNED) {
    void ElMessageBox.alert(`您的账号已被管理员封禁,原因:${data.reason || ''}`, '账号被封禁', {
      confirmButtonText: '确定',
      callback: () => onExit()
    });
    return;
  }
  if (data.type === FORCE_LOGOUT_TYPE.UNREG) {
    void ElMessageBox.alert('您的账号已注销', '提示', {
      confirmButtonText: '确定',
      callback: () => onExit()
    });
    return;
  }
  void ElMessageBox.alert('您已在其他地方登录，将被强制下线', '强制下线通知', {
    confirmButtonText: '确定',
    callback: () => onExit()
  });
};

const handleSystemMessage = (_msg: ChatMessage) => {
  // 系统消息（封禁改走 cmd=2 FORCE_LOGOUT）
};

const onSwitchFullScreen = () => {
  configStore.setFullScreen(!fullScreen.value);
};

watch(
  unreadCount,
  (newCount) => {
    setTitleTip(newCount > 0 ? `${newCount}条未读` : '');
  },
  { immediate: true }
);

onMounted(() => {
  eventBus.on('openUserInfo', onOpenUserInfo);
  eventBus.on('openGroupInfo', onOpenGroupInfo);
  eventBus.on('openFullImage', onOpenFullImage);
  wsApi.close();
  void loadStore()
    .then(() => {
      initRealtime();
    })
    .catch(() => {
      ElMessage.error('初始化失败');
      onExit();
    });
});

onUnmounted(() => {
  isExit.value = true;
  eventBus.off('openUserInfo', onOpenUserInfo);
  eventBus.off('openGroupInfo', onOpenGroupInfo);
  eventBus.off('openFullImage', onOpenFullImage);
  wsApi.close();
});
</script>

<style scoped lang="scss">
.home-page {
  height: 100%;
  width: 100%;
  display: flex;
  justify-content: center;
  align-items: center;
  border-radius: 4px;
  overflow: hidden;
  background: var(--im-color-primary-light-9);

  .app-container {
    width: 62vw;
    height: 80vh;
    display: flex;
    min-height: 660px;
    min-width: 970px;
    position: absolute;
    border-radius: 4px;
    overflow: hidden;
    box-shadow: var(--im-box-shadow-dark);
    transition: 0.2s;

    &.fullscreen {
      transition: 0.2s;
      width: 100vw;
      height: 100vh;
    }
  }

  .navi-bar {
    width: 70px;
    flex-shrink: 0;
    background: linear-gradient(180deg, var(--im-color-primary-light-1) 0%, var(--im-color-primary-light-2) 100%);
    padding-top: 25px;

    .navi-bar-box {
      height: 100%;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      align-items: center;

      .bottom {
        margin-bottom: 25px;
      }
    }

    .link {
      text-decoration: none;
      outline: none;

      &.router-link-active .menu-item {
        color: #fff;
        background: rgba(255, 255, 255, 0.18);
      }

      &:not(.router-link-active) .menu-item:hover {
        color: #fff;
        background: rgba(255, 255, 255, 0.1);
      }
    }

    .menu-item {
      position: relative;
      width: 50px;
      min-height: 50px;
      padding: 6px 0;
      display: flex;
      flex-direction: column;
      justify-content: center;
      align-items: center;
      gap: 4px;
      border-radius: 10px;
      color: rgba(255, 255, 255, 0.8);
      cursor: pointer;

      .icon {
        font-size: 24px;
        line-height: 1;
      }

      .label {
        font-size: 10px;
        line-height: 1;
        white-space: nowrap;
      }

      .unread-text {
        position: absolute;
        top: 2px;
        right: 2px;
        min-width: 16px;
        height: 16px;
        padding: 0 4px;
        border-radius: 8px;
        background: var(--im-color-danger);
        color: #fff;
        font-size: 10px;
        font-weight: 600;
        line-height: 16px;
        text-align: center;
        white-space: nowrap;
        box-sizing: border-box;
      }
    }

    .avatar {
      display: flex;
      justify-content: center;
      margin-bottom: 10px;
      cursor: pointer;
    }

    .menu {
      display: flex;
      flex-direction: column;
      align-items: center;
      margin-top: 32px;
      gap: 24px;
    }

    .bottom-item {
      display: flex;
      justify-content: center;
      align-items: center;
      height: 45px;
      width: 100%;
      cursor: pointer;
      color: rgba(255, 255, 255, 0.7);
      font-size: 22px;

      .icon,
      .el-icon {
        font-size: 22px;
      }

      &:hover {
        color: #fff;
      }
    }
  }

  .content-box {
    flex: 1;
    padding: 0;
    background: var(--im-background);
    text-align: center;
    overflow: hidden;
  }
}
</style>
