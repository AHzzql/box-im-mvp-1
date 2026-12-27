package com.bx.implatform.service.impl;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.baomidou.mybatisplus.extension.service.impl.ServiceImpl;
import com.bx.implatform.contant.Constant;
import com.bx.implatform.contant.RedisKey;
import com.bx.implatform.entity.MessageDeletion;
import com.bx.implatform.enums.DeleteType;
import com.bx.implatform.mapper.MessageDeletionMapper;
import com.bx.implatform.service.MessageDeletionService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.apache.commons.lang3.time.DateUtils;
import org.springframework.cache.annotation.CacheConfig;
import org.springframework.cache.annotation.CacheEvict;
import org.springframework.cache.annotation.Cacheable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Date;
import java.util.List;
import java.util.stream.Collectors;

/**
 * @author Blue
 * @version 1.0
 */
@Slf4j
@Service
@RequiredArgsConstructor
@CacheConfig(cacheNames = RedisKey.IM_CACHE_MESSAGE_DELETION)
public class MessageDeletionServiceImpl extends ServiceImpl<MessageDeletionMapper, MessageDeletion>
    implements MessageDeletionService {

    @CacheEvict(key = "#userId+':'+#chatType+':'+#chatId")
    @Override
    public void deleteByMessage(Long userId, Integer chatType, Long chatId, List<Long> messageIds) {
        List<MessageDeletion> existing = this.list(chatScope(userId, chatType, chatId)
            .in(MessageDeletion::getMessageId, messageIds)
            .select(MessageDeletion::getMessageId));
        List<MessageDeletion> newDeletions = messageIds.stream()
            .filter(id -> existing.stream().noneMatch(row -> id.equals(row.getMessageId())))
            .map(id -> newDeletion(userId, chatType, chatId, id, DeleteType.BY_MESSAGE))
            .collect(Collectors.toList());
        this.saveBatch(newDeletions);
    }

    @CacheEvict(key = "#userId+':'+#chatType+':'+#chatId")
    @Transactional
    @Override
    public void deleteByChat(Long userId, Integer chatType, Long chatId, Long maxMessageId) {
        // 会话删除标记覆盖该位置及以前的单条删除记录。
        this.remove(chatScope(userId, chatType, chatId).le(MessageDeletion::getMessageId, maxMessageId));
        this.save(newDeletion(userId, chatType, chatId, maxMessageId, DeleteType.BY_CHAT));
    }

    private LambdaQueryWrapper<MessageDeletion> chatScope(Long userId, Integer chatType, Long chatId) {
        return Wrappers.<MessageDeletion>lambdaQuery()
            .eq(MessageDeletion::getUserId, userId)
            .eq(MessageDeletion::getChatType, chatType)
            .eq(MessageDeletion::getChatId, chatId);
    }

    private MessageDeletion newDeletion(Long userId, Integer chatType, Long chatId, Long messageId, DeleteType type) {
        MessageDeletion deletion = new MessageDeletion();
        deletion.setUserId(userId);
        deletion.setChatType(chatType);
        deletion.setChatId(chatId);
        deletion.setMessageId(messageId);
        deletion.setDeleteType(type.getCode());
        deletion.setDeleteTime(new Date());
        return deletion;
    }

    @Override
    public List<MessageDeletion> findByChatType(Long userId, Integer chatType) {
        Date minDate = DateUtils.addDays(new Date(), Math.toIntExact(-Constant.MAX_OFFLINE_MESSAGE_DAYS));
        LambdaQueryWrapper<MessageDeletion> wrapper = Wrappers.lambdaQuery();
        wrapper.eq(MessageDeletion::getUserId, userId);
        wrapper.eq(MessageDeletion::getChatType, chatType);
        wrapper.ge(MessageDeletion::getDeleteTime, minDate);
        return this.list(wrapper);
    }

    @Override
    @Cacheable(key = "#userId+':'+#chatType+':'+#chatId")
    public List<MessageDeletion> findByChatIdAndType(Long userId, Integer chatType, Long chatId) {
        Date minDate = DateUtils.addDays(new Date(), Math.toIntExact(-Constant.MAX_OFFLINE_MESSAGE_DAYS));
        return this.list(chatScope(userId, chatType, chatId).ge(MessageDeletion::getDeleteTime, minDate));
    }
}
