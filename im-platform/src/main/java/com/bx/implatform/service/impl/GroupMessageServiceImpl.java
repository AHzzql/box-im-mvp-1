package com.bx.implatform.service.impl;

import cn.hutool.core.collection.CollStreamUtil;
import cn.hutool.core.collection.CollectionUtil;
import cn.hutool.core.date.DateUtil;
import cn.hutool.core.util.StrUtil;
import com.alibaba.fastjson.JSON;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.baomidou.mybatisplus.extension.service.impl.ServiceImpl;
import com.bx.imclient.IMClient;
import com.bx.imcommon.contant.IMConstant;
import com.bx.imcommon.model.IMGroupMessage;
import com.bx.imcommon.model.IMUserInfo;
import com.bx.imcommon.util.CommaTextUtils;
import com.bx.imcommon.util.ThreadPoolExecutorFactory;
import com.bx.implatform.annotation.RedisLock;
import com.bx.implatform.contant.Constant;
import com.bx.implatform.contant.RedisKey;
import com.bx.implatform.delivery.CommitActions;
import com.bx.implatform.delivery.MessageOutbox;
import com.bx.implatform.delivery.SendRequests;
import com.bx.implatform.dto.ChatDeleteDTO;
import com.bx.implatform.dto.GroupMessageDTO;
import com.bx.implatform.dto.GroupMessageHistoryDTO;
import com.bx.implatform.dto.MessageDeleteDTO;
import com.bx.implatform.entity.GroupMember;
import com.bx.implatform.entity.GroupMessage;
import com.bx.implatform.entity.MessageDeletion;
import com.bx.implatform.enums.ChatType;
import com.bx.implatform.enums.DeleteType;
import com.bx.implatform.enums.MessageStatus;
import com.bx.implatform.enums.MessageType;
import com.bx.implatform.exception.GlobalException;
import com.bx.implatform.media.MediaService;
import com.bx.implatform.mapper.GroupMessageMapper;
import com.bx.implatform.service.GroupMemberService;
import com.bx.implatform.service.GroupMessageService;
import com.bx.implatform.service.MessageDeletionService;
import com.bx.implatform.session.SessionContext;
import com.bx.implatform.session.UserSession;
import com.bx.implatform.util.BeanUtils;
import com.bx.implatform.util.SensitiveFilterUtil;
import com.bx.implatform.vo.GroupMessageVO;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.apache.commons.lang3.time.DateUtils;
import org.redisson.api.RLock;
import org.redisson.api.RedissonClient;
import org.springframework.aop.framework.AopContext;
import org.springframework.data.redis.core.RedisTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.util.*;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;

@Slf4j
@Service
@RequiredArgsConstructor
public class GroupMessageServiceImpl extends ServiceImpl<GroupMessageMapper, GroupMessage> implements GroupMessageService {
    private final GroupMemberService groupMemberService;
    private final MessageDeletionService messageDeletionService;
    private final RedisTemplate<String, Object> redisTemplate;
    private final IMClient imClient;
    private final MessageOutbox outbox;
    private final SendRequests requests;
    private final MediaService media;
    private final SensitiveFilterUtil sensitiveFilterUtil;
    private final RedissonClient redissonClient;
    private static final ScheduledThreadPoolExecutor EXECUTOR = ThreadPoolExecutorFactory.getThreadPoolExecutor();

    @Transactional(isolation = Isolation.READ_COMMITTED, rollbackFor = Exception.class)
    @Override
    public GroupMessageVO sendMessage(GroupMessageDTO dto) {
        validMessage(dto);
        UserSession session = SessionContext.getSession();
        GroupMember member = groupMemberService.findByGroupAndUserId(dto.getGroupId(), session.getUserId());
        // 是否在群聊里面
        if (Objects.isNull(member) || member.getQuit()) {
            throw new GlobalException("您已不在群聊里面，无法发送消息");
        }
        SendRequests.Reservation request = requests.claim(session.getUserId(), dto);
        if (request.messageId() != null) {
            return convert(getById(request.messageId()));
        }
        dto.setReceipt(Boolean.TRUE.equals(dto.getReceipt()));
        // 群聊成员列表
        List<Long> userIds = groupMemberService.findUserIdsByGroupId(dto.getGroupId());
        // 不用发给自己
        userIds = userIds.stream().filter(id -> !session.getUserId().equals(id)).collect(Collectors.toList());
        // 保存消息
        GroupMessage message = BeanUtils.copyProperties(dto, GroupMessage.class);
        message.setFileId(media.bindMessage(session.getUserId(), dto.getType(), dto.getContent()));
        message.setSendId(session.getUserId());
        message.setSendTime(new Date());
        message.setSendNickName(member.getShowNickName());
        message.setAtUserIds(CommaTextUtils.asText(dto.getAtUserIds()));
        message.setStatus(MessageStatus.PENDING.code());
        // 过滤内容中的敏感词
        if (MessageType.TEXT.code().equals(dto.getType())) {
            message.setContent(sensitiveFilterUtil.filter(dto.getContent()));
        }
        // 保存消息(走代理触发分布式锁)
        GroupMessageServiceImpl proxy = (GroupMessageServiceImpl) AopContext.currentProxy();
        proxy.saveMessage(message);
        request.bind(message.getId());
        // 群发
        GroupMessageVO vo = convert(message);
        IMGroupMessage<GroupMessageVO> sendMessage = new IMGroupMessage<>();
        sendMessage.setSender(new IMUserInfo(session.getUserId(), session.getTerminal()));
        sendMessage.setRecvIds(userIds);
        sendMessage.setData(vo);
        outbox.enqueue(message, sendMessage);
        log.info("发送群聊消息,发送id:{},群聊id:{},内容:{}", session.getUserId(), dto.getGroupId(), dto.getContent());
        return vo;
    }

    @Transactional
    @Override
    public GroupMessageVO recallMessage(Long id) {
        UserSession session = SessionContext.getSession();
        GroupMessage recallMessage = this.getById(id);
        if (Objects.isNull(recallMessage)) {
            throw new GlobalException("消息不存在");
        }
        if (!recallMessage.getSendId().equals(session.getUserId())) {
            throw new GlobalException("这条消息不是由您发送,无法撤回");
        }
        if (System.currentTimeMillis() - recallMessage.getSendTime()
                .getTime() > IMConstant.ALLOW_RECALL_SECOND * 1000) {
            throw new GlobalException("消息已发送超过5分钟，无法撤回");
        }
        // 判断是否在群里
        GroupMember member = groupMemberService.findByGroupAndUserId(recallMessage.getGroupId(), session.getUserId());
        if (Objects.isNull(member) || Boolean.TRUE.equals(member.getQuit())) {
            throw new GlobalException("您已不在群聊里面，无法撤回消息");
        }
        // 修改数据库
        recallMessage.setStatus(MessageStatus.RECALL.code());
        this.updateById(recallMessage);
        // 生成一条撤回消息
        String recallTip = String.format("%s 撤回了一条消息", member.getShowNickName());
        GroupMessage message = new GroupMessage();
        message.setLocalId(IdWorker.getIdStr());
        message.setStatus(MessageStatus.PENDING.code());
        message.setType(MessageType.RECALL.code());
        message.setGroupId(recallMessage.getGroupId());
        message.setSendId(session.getUserId());
        message.setSendNickName(member.getShowNickName());
        HashMap contentMap = new HashMap();
        contentMap.put("id", id);
        contentMap.put("tip", recallTip);
        message.setContent(JSON.toJSONString(contentMap));
        message.setSendTime(new Date());
        // 保存消息(走代理触发分布式锁)
        GroupMessageServiceImpl proxy = (GroupMessageServiceImpl) AopContext.currentProxy();
        proxy.saveMessage(message);
        // 群发
        List<Long> userIds = groupMemberService.findUserIdsByGroupId(message.getGroupId());
        GroupMessageVO msgInfo = BeanUtils.copyProperties(message, GroupMessageVO.class);
        IMGroupMessage<GroupMessageVO> sendMessage = new IMGroupMessage<>();
        sendMessage.setSender(new IMUserInfo(session.getUserId(), session.getTerminal()));
        sendMessage.setRecvIds(userIds);
        sendMessage.setData(msgInfo);
        outbox.enqueue(message, sendMessage);
        log.info("撤回群聊消息，发送id:{},群聊id:{},内容:{}", session.getUserId(), message.getGroupId(),
                message.getContent());
        return msgInfo;
    }

    @Override
    public List<GroupMessageVO> loadOffineMessage(Long minId) {
        long time = System.currentTimeMillis();
        UserSession session = SessionContext.getSession();
        List<GroupMessage> messages = new ArrayList<>();
        // 查询用户加入的群组
        List<GroupMember> members = groupMemberService.findByUserId(session.getUserId());
        Set<Long> groupIds = members.stream().map(GroupMember::getGroupId).collect(Collectors.toSet());
        // 只能拉取最近N天的消息：
        Date minDate = DateUtils.addDays(new Date(), Math.toIntExact(-Constant.MAX_OFFLINE_MESSAGE_DAYS));
        // 先把时间窗口映射为 id 下界（窗口外最后一条 id），主查询走主键范围
        Long finalMinId = Math.max(minId, findOfflineTimeWindowBoundId(minDate));
        if (!groupIds.isEmpty()) {
            LambdaQueryWrapper<GroupMessage> wrapper = Wrappers.lambdaQuery();
            wrapper.gt(finalMinId > 0, GroupMessage::getId, finalMinId);
            // 时间下界缓存只缩小主键范围，不能替代与历史查询一致的实际时间校验。
            wrapper.ge(GroupMessage::getSendTime, minDate);
            wrapper.in(GroupMessage::getGroupId, groupIds);
            wrapper.orderByDesc(GroupMessage::getId);
            wrapper.last("limit " + Constant.MAX_OFFLINE_MESSAGE_SIZE);
            messages = this.list(wrapper);
        }
        // 保证每个会话至少会拉到一条消息
        if (messages.size() >= Constant.MAX_OFFLINE_MESSAGE_SIZE) {
            messages = appendLastMessageInConversation(groupIds, messages, finalMinId, minDate);
        }
        // 查询退群前的消息
        Date minQuitTime = minDate;
        if (minId > 0) {
            // 如果某个群的退群时间大于起始消息的发送时间，那消息是不用推送的，过滤掉
            GroupMessage message = this.getById(minId);
            if (!Objects.isNull(message) && message.getSendTime().compareTo(minDate) > 0) {
                minQuitTime = message.getSendTime();
            }
        }
        List<GroupMessage> quitMessages = Collections.synchronizedList(new ArrayList<>());
        List<GroupMember> quitMembers = groupMemberService.findQuitMembers(session.getUserId(), minQuitTime);
        quitMembers.parallelStream().forEach(quitMember -> {
            LambdaQueryWrapper<GroupMessage> quitWrapper = Wrappers.lambdaQuery();
            quitWrapper.gt(finalMinId > 0, GroupMessage::getId, finalMinId);
            quitWrapper.between(GroupMessage::getSendTime, minDate, quitMember.getQuitTime());
            quitWrapper.eq(GroupMessage::getGroupId, quitMember.getGroupId());
            quitWrapper.orderByDesc(GroupMessage::getId);
            quitWrapper.last("limit 100");
            List<GroupMessage> groupMessages = this.list(quitWrapper);
            quitMessages.addAll(groupMessages);
        });
        messages.addAll(quitMessages);
        members.addAll(quitMembers);
        // 已经删除的消息
        List<MessageDeletion> deletions =
                messageDeletionService.findByChatType(session.getUserId(), ChatType.GROUP.getCode());
        // 整个会话删掉的消息就不再推送了
        messages = messages.stream().filter(m -> !isDeleteChat(m, deletions)).collect(Collectors.toList());
        // 转成map方便提取
        Map<Long, GroupMember> groupMemberMap = CollStreamUtil.toIdentityMap(members, GroupMember::getGroupId);
        // 通过群聊对消息进行分组
        Map<Long, List<GroupMessage>> messageGroupMap =
                messages.stream().collect(Collectors.groupingBy(GroupMessage::getGroupId));
        List<GroupMessageVO> vos = new LinkedList<>();
        for (Map.Entry<Long, List<GroupMessage>> entry : messageGroupMap.entrySet()) {
            Long groupId = entry.getKey();
            List<GroupMessage> groupMessages = entry.getValue();
            // 填充消息状态
            String key = StrUtil.join(":", RedisKey.IM_GROUP_READED_POSITION, groupId);
            Object o = redisTemplate.opsForHash().get(key, session.getUserId().toString());
            long readedMaxId = Objects.isNull(o) ? -1 : Long.parseLong(o.toString());
            ReceiptReaders readers = null;
            for (GroupMessage m : groupMessages) {
                // 排除加群之前的消息
                GroupMember member = groupMemberMap.get(m.getGroupId());
                if (DateUtil.compare(member.getCreatedTime(), m.getSendTime()) > 0) {
                    continue;
                }
                // 组装vo
                GroupMessageVO vo = convert(m);
                // 标记已经删除的消息
                vo.setDeleted(isDeleteMessage(m, deletions));
                // 填充状态
                if (MessageStatus.PENDING.code().equals(m.getStatus()) && readedMaxId >= m.getId()) {
                    vo.setStatus(readedMaxId >= m.getId() ? MessageStatus.READED.code() : MessageStatus.PENDING.code());
                }
                // 针对回执消息填充已读人数
                if (m.getReceipt() && m.getSendId().equals(session.getUserId())) {
                    if (readers == null) readers = receiptReaders(m.getGroupId(), key);
                    readers.fill(m, vo);
                }
                vos.add(vo);
            }
        }
        log.info("拉取离线群聊消息,用户id:{},数量:{},耗时:{},minId:{}", session.getUserId(), vos.size(),
                System.currentTimeMillis() - time, minId);
        // 排序
        return vos.stream().sorted(Comparator.comparing(GroupMessageVO::getId)).collect(Collectors.toList());
    }

    @Override
    @RedisLock(prefixKey = RedisKey.IM_LOCK_GROUP_READ,
            key = "#groupId + ':' + T(com.bx.implatform.session.SessionContext).getSession().getUserId()")
    public void readedMessage(Long groupId, Long messageId) {
        UserSession session = SessionContext.getSession();
        GroupMember member = requireReader(groupId, session.getUserId());
        if (messageId == null) {
            messageId = findMaxMessageId(groupId);
            if (messageId < 0) return;
        }
        GroupMessage boundary = requireVisibleMessage(member, messageId);
        String key = StrUtil.join(":", RedisKey.IM_GROUP_READED_POSITION, groupId);
        String field = session.getUserId().toString();
        Object val = redisTemplate.opsForHash().get(key, field);
        long maxReadedId = val == null ? 0 : Long.parseLong(val.toString());
        if (messageId <= maxReadedId) return;
        // 仍以原版群 Hash 为准，读、比较、推进在同一个成员锁内。
        redisTemplate.opsForHash().put(key, field, messageId);
        // 推送消息给自己的其他终端,同步清空会话列表中的未读数量
        GroupMessageVO msgInfo = new GroupMessageVO();
        msgInfo.setType(MessageType.READED.code());
        msgInfo.setId(messageId);
        msgInfo.setSeqNo(boundary.getSeqNo());
        msgInfo.setSendTime(new Date());
        msgInfo.setSendId(session.getUserId());
        msgInfo.setGroupId(groupId);
        IMGroupMessage<GroupMessageVO> sendMessage = new IMGroupMessage<>();
        sendMessage.setSender(new IMUserInfo(session.getUserId(), session.getTerminal()));
        sendMessage.setSendToSelf(true);
        sendMessage.setData(msgInfo);
        sendMessage.setSendResult(false);
        pushReadState(sendMessage);
        // 每批仍为 10 条。仅在有手动回执时读取全群位置；用主键前进，不跳过第 11 条。
        ReceiptReaders readers = null;
        final int pageSize = 10;
        while (maxReadedId < messageId) {
            LambdaQueryWrapper<GroupMessage> wrapper = Wrappers.lambdaQuery();
            wrapper.select(GroupMessage::getId, GroupMessage::getSendId, GroupMessage::getLocalId,
                    GroupMessage::getSendTime, GroupMessage::getReceiptOk);
            wrapper.eq(GroupMessage::getGroupId, groupId);
            wrapper.gt(GroupMessage::getId, maxReadedId);
            wrapper.le(GroupMessage::getId, messageId);
            wrapper.ge(GroupMessage::getSendTime, member.getCreatedTime());
            wrapper.ne(GroupMessage::getSendId, session.getUserId());
            wrapper.ne(GroupMessage::getStatus, MessageStatus.RECALL.code());
            wrapper.eq(GroupMessage::getReceipt, true);
            wrapper.orderByAsc(GroupMessage::getId).last("limit " + pageSize);
            List<GroupMessage> receiptMessages = this.list(wrapper);
            if (receiptMessages.isEmpty()) break;
            if (readers == null) readers = receiptReaders(groupId, key);
            for (GroupMessage receiptMessage : receiptMessages) {
                boolean completed = Boolean.TRUE.equals(receiptMessage.getReceiptOk());
                Receipt receipt = readers.forMessage(receiptMessage);
                // 只推进完成标记，不整行写回旧快照，以免覆盖并发撤回。
                if (!completed && receipt.complete()) {
                    lambdaUpdate().eq(GroupMessage::getId, receiptMessage.getId())
                            .eq(GroupMessage::getReceiptOk, false)
                            .ne(GroupMessage::getStatus, MessageStatus.RECALL.code())
                            .set(GroupMessage::getReceiptOk, true).update();
                }
                // 推送给回执消息发送方，更新已读人数
                msgInfo = new GroupMessageVO();
                msgInfo.setId(receiptMessage.getId());
                msgInfo.setLocalId(receiptMessage.getLocalId());
                msgInfo.setGroupId(groupId);
                msgInfo.setReadedCount(receipt.userIds().size());
                msgInfo.setReceiptOk(receipt.complete());
                msgInfo.setType(MessageType.RECEIPT.code());
                sendMessage = new IMGroupMessage<>();
                sendMessage.setSender(new IMUserInfo(session.getUserId(), session.getTerminal()));
                sendMessage.setRecvIds(List.of(receiptMessage.getSendId()));
                sendMessage.setData(msgInfo);
                sendMessage.setSendToSelf(false);
                sendMessage.setSendResult(false);
                pushReadState(sendMessage);
            }
            if (receiptMessages.size() < pageSize) break;
            maxReadedId = receiptMessages.get(receiptMessages.size() - 1).getId();
        }
    }

    private void pushReadState(IMGroupMessage<GroupMessageVO> event) {
        try {
            imClient.sendGroupMessage(event);
        } catch (RuntimeException ex) {
            // 位置已推进。一条通知投递失败不能中断后续回执统计或误报已读失败。
            log.warn("群已读通知失败，群id:{},消息id:{},类型:{}", event.getData().getGroupId(),
                    event.getData().getId(), event.getData().getType(), ex);
        }
    }

    private GroupMember requireReader(Long groupId, Long userId) {
        GroupMember member = groupMemberService.findByGroupAndUserId(groupId, userId);
        if (member == null || member.getQuit()) throw new GlobalException("您已不在群聊里面");
        return member;
    }

    private GroupMessage requireVisibleMessage(GroupMember member, Long messageId) {
        GroupMessage message = lambdaQuery().select(GroupMessage::getId, GroupMessage::getGroupId,
                        GroupMessage::getSendId, GroupMessage::getSendTime, GroupMessage::getSeqNo,
                        GroupMessage::getStatus)
                .eq(GroupMessage::getId, messageId).one();
        if (message == null || !member.getGroupId().equals(message.getGroupId())
                || member.getCreatedTime().after(message.getSendTime())) {
            throw new GlobalException("消息不属于当前群聊可见范围");
        }
        return message;
    }

    @Override
    public List<Long> findReadedUsers(Long groupId, Long messageId) {
        GroupMember member = requireReader(groupId, SessionContext.getSession().getUserId());
        GroupMessage message = requireVisibleMessage(member, messageId);
        if (MessageStatus.RECALL.code().equals(message.getStatus())) throw new GlobalException("消息已撤回");
        String key = StrUtil.join(":", RedisKey.IM_GROUP_READED_POSITION, groupId);
        return receiptReaders(groupId, key).forMessage(message).userIds();
    }

    @Override
    public List<GroupMessageVO> loadHistoryMessage(GroupMessageHistoryDTO dto) {
        UserSession session = SessionContext.getSession();
        GroupMember member = groupMemberService.findByGroupAndUserId(dto.getGroupId(), session.getUserId());
        if (Objects.isNull(member)) {
            throw new GlobalException("您已不在群聊里面");
        }
        LambdaQueryWrapper<GroupMessage> wrapper = Wrappers.lambdaQuery();
        wrapper.eq(GroupMessage::getGroupId, dto.getGroupId());
        if (CollectionUtil.isNotEmpty(dto.getLocalIds())) {
            wrapper.in(GroupMessage::getLocalId, dto.getLocalIds());
        } else if (CollectionUtil.isNotEmpty(dto.getSeqNos())) {
            wrapper.in(GroupMessage::getSeqNo, dto.getSeqNos());
        } else if (!Objects.isNull(dto.getMaxSeqNo()) && !Objects.isNull(dto.getMinSeqNo())) {
            wrapper.between(GroupMessage::getSeqNo, dto.getMinSeqNo(), dto.getMaxSeqNo());
        }
        // 退群后的消息不再拉取
        if (member.getQuit()) {
            wrapper.le(GroupMessage::getSendTime, member.getQuitTime());
        }
        // 进群前和60天前的消息都不再拉取
        Date minDate = DateUtils.addDays(new Date(), Math.toIntExact(-Constant.MAX_OFFLINE_MESSAGE_DAYS));
        minDate = minDate.after(member.getCreatedTime()) ? minDate : member.getCreatedTime();
        wrapper.ge(GroupMessage::getSendTime, minDate);
        wrapper.orderByAsc(GroupMessage::getSeqNo);
        wrapper.last("limit 100");
        List<GroupMessage> messages = this.list(wrapper);
        if (CollectionUtil.isEmpty(messages)) {
            return new ArrayList<>();
        }
        List<MessageDeletion> deletions =
                messageDeletionService.findByChatIdAndType(session.getUserId(), ChatType.GROUP.getCode(), dto.getGroupId());
        // 整个会话删掉的消息就不再推送了
        messages = messages.stream().filter(m -> !isDeleteChat(m, deletions)).collect(Collectors.toList());
        // 填充消息状态
        String key = StrUtil.join(":", RedisKey.IM_GROUP_READED_POSITION, dto.getGroupId());
        Object o = redisTemplate.opsForHash().get(key, session.getUserId().toString());
        long readedMaxId = Objects.isNull(o) ? -1 : Long.parseLong(o.toString());
        ReceiptReaders readers = null;
        List<GroupMessageVO> vos = new ArrayList<>();
        // 转换vo
        for (GroupMessage m : messages) {
            GroupMessageVO vo = convert(m);
            // 标记已经删除的消息
            vo.setDeleted(isDeleteMessage(m, deletions));
            // 填充状态
            if (MessageStatus.PENDING.code().equals(m.getStatus()) && readedMaxId >= m.getId()) {
                vo.setStatus(MessageStatus.READED.code());
            }
            // 回执消息填充已读人数
            if (m.getReceipt() && m.getSendId().equals(session.getUserId())) {
                if (readers == null) readers = receiptReaders(m.getGroupId(), key);
                readers.fill(m, vo);
            }
            vos.add(vo);
        }
        return vos;
    }


    @Override
    public void deleteMessage(MessageDeleteDTO dto) {
        UserSession session = SessionContext.getSession();
        messageDeletionService.deleteByMessage(session.getUserId(), ChatType.GROUP.getCode(), dto.getChatId(),
                dto.getMessageIds());
    }

    @Override
    public void deleteChat(ChatDeleteDTO dto) {
        UserSession session = SessionContext.getSession();
        // 获取会话中最后一条消息
        Long maxMessageId = findMaxMessageId(dto.getChatId());
        if (maxMessageId < 0) {
            return;
        }
        // 保存删除记录
        messageDeletionService.deleteByChat(session.getUserId(), ChatType.GROUP.getCode(), dto.getChatId(),
                maxMessageId);
    }

    /**
     * 保存消息 加分布式锁是为了让数据库自增id和seq_no保持同序
     */
    @Override
    @RedisLock(prefixKey = RedisKey.IM_LOCK_GROUP_MESSAGE_SAVE, key = "#message.groupId", throughTransaction = true)
    public void saveMessage(GroupMessage message) {
        if (StrUtil.isEmpty(message.getLocalId())) {
            message.setLocalId(IdWorker.getIdStr());
        }
        message.setSeqNo(getNextSeqNo(message.getGroupId()));
        if (!save(message)) {
            throw new IllegalStateException("消息保存失败");
        }
        // 提交后、会话锁释放前更新末条缓存
        String key = StrUtil.join(":", RedisKey.IM_GROUP_MESSAGE_MAX_ID, message.getGroupId());
        CommitActions.afterCommit(() -> redisTemplate.opsForValue().set(
                key, message.getId(), Constant.MAX_OFFLINE_MESSAGE_DAYS, TimeUnit.DAYS));
    }

    // 回执页只抓取一次成员与位置，普通消息不读取全群位置。只计算当时已入群且仍在群内的接收人。
    private ReceiptReaders receiptReaders(Long groupId, String key) {
        List<GroupMember> members = groupMemberService.lambdaQuery()
                .select(GroupMember::getUserId, GroupMember::getCreatedTime)
                .eq(GroupMember::getGroupId, groupId).eq(GroupMember::getQuit, false).list();
        return new ReceiptReaders(members, redisTemplate.opsForHash().entries(key));
    }

    private record Receipt(List<Long> userIds, boolean complete) {}

    private record ReceiptReaders(List<GroupMember> members, Map<Object, Object> positions) {
        Receipt forMessage(GroupMessage message) {
            List<Long> userIds = new ArrayList<>();
            int recipients = 0;
            for (GroupMember member : members) {
                Long userId = member.getUserId();
                if (userId.equals(message.getSendId()) || member.getCreatedTime().after(message.getSendTime())) continue;
                recipients++;
                Object value = positions.get(userId.toString());
                if (value != null && Long.parseLong(value.toString()) >= message.getId()) userIds.add(userId);
            }
            return new Receipt(userIds, recipients > 0 && userIds.size() == recipients);
        }

        void fill(GroupMessage message, GroupMessageVO vo) {
            Receipt receipt = forMessage(message);
            vo.setReadedCount(receipt.userIds().size());
            vo.setReceiptOk(receipt.complete());
        }
    }

    private void validMessage(GroupMessageDTO dto) {
        if (MessageType.TEXT.code().equals(dto.getType()) && dto.getContent().length() > Constant.MAX_MESSAGE_LENGTH) {
            throw new GlobalException(String.format("消息长度不能大于%s个字符", Constant.MAX_MESSAGE_LENGTH));
        }
        try {
            // 非文字消息-保证数据格式是json,防止前端报错
            if (!MessageType.TEXT.code().equals(dto.getType())) {
                JSON.parse(dto.getContent());
            }
        } catch (Exception e) {
            throw new GlobalException("消息格式异常");
        }
    }

    private Long getNextSeqNo(Long groupId) {
        String key = StrUtil.join(":", RedisKey.IM_GROUP_MESSAGE_MAX_SEQ, groupId);
        Long seqNo = redisTemplate.opsForValue().increment(key);
        if (seqNo > 1L) {
            return seqNo;
        }
        redisTemplate.delete(key);
        RLock lock = redissonClient.getLock(RedisKey.IM_LOCK_GROUP_MESSAGE_MAX_SEQ);
        lock.lock();
        try {
            //Double check
            if (redisTemplate.hasKey(key)) {
                return redisTemplate.opsForValue().increment(key);
            }
            LambdaQueryWrapper<GroupMessage> wrapper = Wrappers.lambdaQuery();
            wrapper.eq(GroupMessage::getGroupId, groupId);
            wrapper.orderByDesc(GroupMessage::getSeqNo);
            wrapper.last("limit 1");
            GroupMessage lastMessage = this.getOne(wrapper);
            seqNo = 1L;
            if (!Objects.isNull(lastMessage) && !Objects.isNull(lastMessage.getSeqNo())) {
                seqNo += lastMessage.getSeqNo();
            }
            redisTemplate.opsForValue().set(key, seqNo);
            return seqNo;
        } finally {
            lock.unlock();
        }
    }

    Long findMaxMessageId(Long groupId) {
        String key = StrUtil.join(":", RedisKey.IM_GROUP_MESSAGE_MAX_ID, groupId);
        Object id = redisTemplate.opsForValue().get(key);
        if (!Objects.isNull(id)) {
            return Long.parseLong(id.toString());
        }
        LambdaQueryWrapper<GroupMessage> wrapper = Wrappers.lambdaQuery();
        wrapper.eq(GroupMessage::getGroupId, groupId);
        wrapper.orderByDesc(GroupMessage::getId);
        wrapper.last("limit 1");
        GroupMessage message = this.getOne(wrapper);
        if (!Objects.isNull(message)) {
            redisTemplate.opsForValue().set(key, message.getId());
            return message.getId();
        }
        return -1L;
    }

    private String buildMaxMessageIdKey(Long groupId) {
        return StrUtil.join(":", RedisKey.IM_GROUP_MESSAGE_MAX_ID, groupId);
    }

    /**
     * 查询离线时间窗口外的最后一条消息 id，作为 id > bound 的下界。
     */
    private Long findOfflineTimeWindowBoundId(Date minDate) {
        String key = RedisKey.IM_GROUP_OFFLINE_TIME_MIN_ID;
        Object cached = redisTemplate.opsForValue().get(key);
        if (!Objects.isNull(cached)) {
            return Long.parseLong(cached.toString());
        }
        LambdaQueryWrapper<GroupMessage> wrapper = Wrappers.lambdaQuery();
        wrapper.select(GroupMessage::getId);
        wrapper.lt(GroupMessage::getSendTime, minDate);
        wrapper.orderByDesc(GroupMessage::getSendTime);
        wrapper.orderByDesc(GroupMessage::getId);
        wrapper.last("limit 1");
        GroupMessage message = this.getOne(wrapper);
        if (Objects.isNull(message)) {
            return 0L;
        }
        redisTemplate.opsForValue().set(key, message.getId(), 30, TimeUnit.MINUTES);
        return message.getId();
    }

    List<GroupMessage> appendLastMessageInConversation(Set<Long> groupIds, List<GroupMessage> messages, Long minId, Date minDate) {
        groupIds = new HashSet<>(groupIds);
        Set<Long> existIds = messages.stream().map(GroupMessage::getGroupId).collect(Collectors.toSet());
        // 移除已经拉到消息的会话
        groupIds.removeAll(existIds);
        if (groupIds.isEmpty()) {
            return messages;
        }
        List<Long> conversations = new ArrayList<>(groupIds);
        List<String> keys = conversations.stream().map(this::buildMaxMessageIdKey).collect(Collectors.toList());
        List<Long> maxMessageIds = OfflineMessageHeads.resolve(getBaseMapper(), "group_id", conversations,
                redisTemplate.opsForValue().multiGet(keys), minId, messages.get(0).getId(), minDate);
        if (maxMessageIds.isEmpty()) {
            return messages;
        }
        LambdaQueryWrapper<GroupMessage> wrapper = Wrappers.lambdaQuery();
        wrapper.ge(GroupMessage::getSendTime, minDate);
        wrapper.in(GroupMessage::getGroupId, conversations);
        wrapper.in(GroupMessage::getId, maxMessageIds);
        List<GroupMessage> lastMessages = this.list(wrapper);
        messages.addAll(lastMessages);
        return messages;
    }

    private Boolean isDeleteMessage(GroupMessage message, List<MessageDeletion> deletions) {
        return deletions.stream().anyMatch(deletion -> {
            if (!message.getGroupId().equals(deletion.getChatId())) {
                return false;
            }
            if (DeleteType.BY_MESSAGE.getCode().equals(deletion.getDeleteType())) {
                return message.getId().equals(deletion.getMessageId());
            }
            return false;
        });
    }

    private Boolean isDeleteChat(GroupMessage message, List<MessageDeletion> deletions) {
        return deletions.stream().anyMatch(deletion -> {
            if (!message.getGroupId().equals(deletion.getChatId())) {
                return false;
            }
            if (DeleteType.BY_CHAT.getCode().equals(deletion.getDeleteType())) {
                return deletion.getMessageId() >= message.getId();
            }
            return false;
        });
    }

    private GroupMessageVO convert(GroupMessage message) {
        // 不填充无意义的字段，尽可能压缩报文体积
        GroupMessageVO vo = new GroupMessageVO();
        vo.setId(message.getId());
        vo.setSeqNo(message.getSeqNo());
        vo.setLocalId(message.getLocalId());
        vo.setGroupId(message.getGroupId());
        vo.setContent(message.getContent());
        vo.setSendTime(message.getSendTime());
        vo.setSendId(message.getSendId());
        vo.setSendNickName(message.getSendNickName());
        vo.setType(message.getType());
        vo.setStatus(message.getStatus());
        if (StrUtil.isNotEmpty(message.getAtUserIds())) {
            List<String> ids = CommaTextUtils.asList(message.getAtUserIds());
            vo.setAtUserIds(ids.stream().map(id -> Long.parseLong(id)).collect(Collectors.toList()));
        }
        if (message.getReceipt()) {
            vo.setReceipt(message.getReceipt());
            vo.setReceiptOk(message.getReceiptOk());
            vo.setReadedCount(0);
        }
        return vo;
    }

}
