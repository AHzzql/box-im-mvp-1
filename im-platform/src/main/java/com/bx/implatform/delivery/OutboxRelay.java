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
import org.springframework.scheduling.TaskScheduler;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

@Slf4j
@Component
@RequiredArgsConstructor
public class OutboxRelay {
    private final OutboxStore store;
    private final ObjectMapper json;
    private final IMClient imClient;
    private final TaskScheduler scheduler;
    private final AtomicBoolean running = new AtomicBoolean();

    @Scheduled(fixedDelay = 1000)
    public void sweep() {
        store.expireLeases();
        wake();
    }

    public void wake() {
        if (running.compareAndSet(false, true)) {
            try {
                scheduler.schedule(this::drain, Instant.now());
            } catch (RuntimeException ex) {
                running.set(false);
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
                    // claim 已经提交，网络操作不占用数据库事务。
                    updated = store.finish(work, dispatch(work));
                } catch (Exception ex) {
                    log.error("消息投递失败，事件:{}，次数:{}", work.eventId(), work.number(), ex);
                    updated = store.retry(work, ex);
                }
                if (!updated) {
                    log.warn("投递租约已过期，忽略本次结果，事件:{}", work.eventId());
                }
            }
        } finally {
            running.set(false);
        }
        wake();
    }

    private boolean dispatch(OutboxStore.Attempt work) throws JsonProcessingException {
        if (work.group()) {
            IMGroupMessage<GroupMessageVO> push = json.readValue(work.payload(), new TypeReference<>() {});
            imClient.sendGroupMessage(push);
        } else {
            List<IMPrivateMessage<PrivateMessageVO>> batch = json.readValue(work.payload(), new TypeReference<>() {});
            batch.forEach(imClient::sendPrivateMessage);
        }
        // 原版 IMClient 正常返回表示已处理（含离线分流），不代表接收端送达。
        return true;
    }
}
