package com.bx.implatform.delivery;

import com.bx.imclient.IMClient;
import com.bx.imcommon.model.IMGroupMessage;
import com.bx.imcommon.model.IMPrivateMessage;
import com.bx.implatform.vo.GroupMessageVO;
import com.bx.implatform.vo.PrivateMessageVO;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.dao.TransientDataAccessException;
import org.springframework.retry.support.RetryTemplate;
import org.springframework.scheduling.TaskScheduler;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.List;
import java.util.concurrent.Semaphore;

@Slf4j
@Component
@RequiredArgsConstructor
public class OutboxRelay {
    private final OutboxStore store;
    private final ObjectMapper json;
    private final IMClient imClient;
    private final TaskScheduler scheduler;
    // 不同会话可同时发布，数据库队首条件仍保证一个会话只有一条在途。
    private final Semaphore workers = new Semaphore(2);
    // 只重试已确定结果的条件更新，绝不能把网络发布包进重试。
    private final RetryTemplate resultWrites = RetryTemplate.builder()
            .retryOn(TransientDataAccessException.class).maxAttempts(3).fixedBackoff(40).build();

    @Scheduled(fixedDelay = 1000)
    public void sweep() {
        store.expireLeases();
        wake();
    }

    public void wake() {
        if (workers.tryAcquire()) {
            try {
                scheduler.schedule(this::drain, Instant.now());
            } catch (RuntimeException ex) {
                workers.release();
                throw ex;
            }
        }
    }

    private void drain() {
        try {
            for (int count = 0; count < 100; count++) {
                OutboxStore.Attempt work = store.claim();
                if (work == null) {
                    return;
                }
                boolean updated;
                try {
                    updated = deliver(work);
                } catch (RuntimeException ex) {
                    // 写回结果不确定，保留原租约，由原到期回收流程兜底。
                    log.error("投递状态写回失败，事件:{}，尝试:{}", work.eventId(), work.token(), ex);
                    return;
                }
                if (!updated) {
                    log.warn("投递租约已过期，忽略本次结果，事件:{}", work.eventId());
                }
            }
        } finally {
            workers.release();
        }
        wake();
    }

    private boolean deliver(OutboxStore.Attempt work) {
        final boolean published;
        try {
            // 领取已提交，网络操作不占用数据库事务。
            published = dispatch(work);
        } catch (Exception ex) {
            log.error("消息投递失败，事件:{}，次数:{}", work.eventId(), work.number(), ex);
            return resultWrites.execute(context -> store.retry(work, ex));
        }
        return resultWrites.execute(context -> store.finish(work, published));
    }

    private boolean dispatch(OutboxStore.Attempt work) throws JsonProcessingException {
        if (work.group()) {
            IMGroupMessage<GroupMessageVO> push = json.readValue(work.payload(), new TypeReference<>() {});
            return imClient.dispatchGroup(push, work.eventId());
        } else {
            List<IMPrivateMessage<PrivateMessageVO>> batch = json.readValue(work.payload(), new TypeReference<>() {});
            boolean published = false;
            for (IMPrivateMessage<PrivateMessageVO> push : batch) {
                published |= imClient.dispatchPrivate(push, work.eventId());
            }
            return published;
        }
    }
}
