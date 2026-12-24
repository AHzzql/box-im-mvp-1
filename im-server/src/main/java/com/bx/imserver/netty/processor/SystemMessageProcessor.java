package com.bx.imserver.netty.processor;

import cn.hutool.core.collection.CollectionUtil;
import com.bx.imcommon.contant.IMRedisKey;
import com.bx.imcommon.enums.IMCmdType;
import com.bx.imcommon.enums.IMSendCode;
import com.bx.imcommon.model.IMBatchSendResult;
import com.bx.imcommon.model.IMRecvInfo;
import com.bx.imcommon.model.IMSendInfo;
import com.bx.imcommon.model.IMUserInfo;
import com.bx.imcommon.mq.MessageTransport;
import com.bx.imcommon.mq.SystemReceipts;
import com.bx.imcommon.util.ThreadPoolExecutorFactory;
import com.bx.imserver.netty.UserChannelCtxMap;
import io.netty.channel.ChannelHandlerContext;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Objects;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

@Slf4j
@Component
@RequiredArgsConstructor
public class SystemMessageProcessor extends AbstractMessageProcessor<IMRecvInfo> {

    private final MessageTransport transport;
    private final SystemReceipts receipts;
    private final ScheduledThreadPoolExecutor EXECUTOR = ThreadPoolExecutorFactory.getThreadPoolExecutor();

    @Override
    public void process(IMRecvInfo recvInfo) {
        processConfirmed(recvInfo, null).whenComplete((ignored, failure) -> {
            if (failure != null) log.error("系统消息结果入队失败", failure);
        });
    }

    public CompletableFuture<Void> processConfirmed(IMRecvInfo recvInfo, String eventId) {
        var batch = eventId == null ? new SystemReceipts.Batch(recvInfo.getReceivers(), List.of())
                : receipts.select(eventId, "write", recvInfo.getReceivers());
        List<IMUserInfo> receivers = batch.pending();
        log.info("接收到系统消息,接收用户数量:{}，内容:{}", receivers.size(), recvInfo.getData());
        List<IMUserInfo> noChannelReceivers = new ArrayList<>();
        List<IMUserInfo> errorReceivers = new ArrayList<>();
        List<PushTask> pushTasks = new ArrayList<>(receivers.size());
        for (IMUserInfo receiver : receivers) {
            try {
                ChannelHandlerContext channelCtx =
                    UserChannelCtxMap.getChannelCtx(receiver.getId(), receiver.getTerminal());
                if (!Objects.isNull(channelCtx)) {
                    IMSendInfo<Object> sendInfo = new IMSendInfo<>();
                    sendInfo.setCmd(IMCmdType.SYSTEM_MESSAGE.code());
                    sendInfo.setData(recvInfo.getData());
                    pushTasks.add(new PushTask(receiver, channelCtx.channel().writeAndFlush(sendInfo)));
                } else {
                    noChannelReceivers.add(receiver);
                    log.error("未找到channel，接收者:{}，内容:{}", receiver.getId(), recvInfo.getData());
                }
            } catch (Exception e) {
                errorReceivers.add(receiver);
                log.error("发送异常，接收者:{}，内容:{}", receiver.getId(), recvInfo.getData(), e);
            }
        }
        return CompletableFuture.allOf(
                sendResult(recvInfo, noChannelReceivers, IMSendCode.NOT_FIND_CHANNEL, eventId),
                sendResult(recvInfo, errorReceivers, IMSendCode.UNKONW_ERROR, eventId),
                // 上次可能已写入通道但回传未确认，仅重发结果。业务端按终端过滤重复回调。
                sendResult(recvInfo, batch.completed(), IMSendCode.SUCCESS, eventId),
                listenPushResults(recvInfo, pushTasks, eventId));
    }

    private CompletableFuture<Void> listenPushResults(IMRecvInfo recvInfo, List<PushTask> pushTasks, String eventId) {
        if (CollectionUtil.isEmpty(pushTasks) || (eventId == null && !Boolean.TRUE.equals(recvInfo.getSendResult()))) {
            return CompletableFuture.completedFuture(null);
        }
        CompletableFuture<Void> written = new CompletableFuture<>();
        List<IMUserInfo> successReceivers = Collections.synchronizedList(new ArrayList<>(pushTasks.size()));
        List<IMUserInfo> asyncErrorReceivers = Collections.synchronizedList(new ArrayList<>());
        AtomicInteger pendingPush = new AtomicInteger(pushTasks.size());
        AtomicBoolean loopFinished = new AtomicBoolean(false);
        Runnable tryComplete = () -> {
            if (loopFinished.get() && pendingPush.get() == 0) {
                written.complete(null);
            }
        };
        for (PushTask task : pushTasks) {
            IMUserInfo receiver = task.getReceiver();
            task.getFuture().addListener(f -> {
                if (f.isSuccess()) {
                    successReceivers.add(receiver);
                } else {
                    asyncErrorReceivers.add(receiver);
                    log.error("消息推送失败，接收者:{}，内容:{}", receiver.getId(), recvInfo.getData(), f.cause());
                }
                pendingPush.decrementAndGet();
                tryComplete.run();
            });
        }
        loopFinished.set(true);
        tryComplete.run();
        // Redis 写入和回传确认都不占用 Netty 的事件线程。
        return written.thenComposeAsync(ignored -> {
            if (eventId != null) receipts.complete(eventId, "write", successReceivers);
            return CompletableFuture.allOf(
                    sendResult(recvInfo, successReceivers, IMSendCode.SUCCESS, eventId),
                    sendResult(recvInfo, asyncErrorReceivers, IMSendCode.UNKONW_ERROR, eventId));
        }, EXECUTOR);
    }

    private CompletableFuture<Void> sendResult(IMRecvInfo recvInfo, List<IMUserInfo> receivers,
                                               IMSendCode sendCode, String eventId) {
        if (Boolean.TRUE.equals(recvInfo.getSendResult()) && CollectionUtil.isNotEmpty(receivers)) {
            return CompletableFuture.runAsync(() -> {
                IMBatchSendResult<Object> result = new IMBatchSendResult<>();
                result.setSender(recvInfo.getSender());
                result.setReceivers(receivers);
                result.setCode(sendCode.code());
                result.setData(recvInfo.getData());
                transport.publish(IMRedisKey.IM_RESULT_SYSTEM_QUEUE, recvInfo.getServiceName(), result,
                        eventId == null ? null : eventId + ":" + sendCode.code());
            }, EXECUTOR);
        }
        return CompletableFuture.completedFuture(null);
    }
}
