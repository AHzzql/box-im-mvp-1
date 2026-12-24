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
public class GroupMessageProcessor extends AbstractMessageProcessor<IMRecvInfo> {

    private final MessageTransport transport;
    private final ScheduledThreadPoolExecutor EXECUTOR = ThreadPoolExecutorFactory.getThreadPoolExecutor();

    @Override
    public void process(IMRecvInfo recvInfo) {
        processConfirmed(recvInfo, null).whenComplete((ignored, failure) -> {
            if (failure != null) log.error("推送结果入队失败", failure);
        });
    }

    public CompletableFuture<Void> processConfirmed(IMRecvInfo recvInfo, String eventId) {
        IMUserInfo sender = recvInfo.getSender();
        List<IMUserInfo> receivers = recvInfo.getReceivers();
        log.info("接收到群消息，发送者:{},接收用户数量:{}，内容:{}", sender.getId(), receivers.size(), recvInfo.getData());
        List<IMUserInfo> noChannelReceivers = new ArrayList<>();
        List<IMUserInfo> errorReceivers = new ArrayList<>();
        List<PushTask> pushTasks = new ArrayList<>(receivers.size());
        for (IMUserInfo receiver : receivers) {
            try {
                ChannelHandlerContext channelCtx =
                    UserChannelCtxMap.getChannelCtx(receiver.getId(), receiver.getTerminal());
                if (!Objects.isNull(channelCtx)) {
                    IMSendInfo<Object> sendInfo = new IMSendInfo<>();
                    sendInfo.setCmd(IMCmdType.GROUP_MESSAGE.code());
                    sendInfo.setData(recvInfo.getData());
                    pushTasks.add(new PushTask(receiver, channelCtx.channel().writeAndFlush(sendInfo)));
                } else {
                    noChannelReceivers.add(receiver);
                    log.error("未找到channel,发送者:{},接收id:{}，内容:{}", sender.getId(), receiver.getId(),
                        recvInfo.getData());
                }
            } catch (Exception e) {
                errorReceivers.add(receiver);
                log.error("发送消息异常,发送者:{},接收id:{}，内容:{}", sender.getId(), receiver.getId(),
                    recvInfo.getData(), e);
            }
        }
        return CompletableFuture.allOf(
                sendResult(recvInfo, noChannelReceivers, IMSendCode.NOT_FIND_CHANNEL, eventId),
                sendResult(recvInfo, errorReceivers, IMSendCode.UNKONW_ERROR, eventId),
                listenPushResults(recvInfo, sender, pushTasks, eventId));
    }

    private CompletableFuture<Void> listenPushResults(IMRecvInfo recvInfo, IMUserInfo sender, List<PushTask> pushTasks,
                                                       String eventId) {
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
                    log.error("消息推送失败,发送者:{},接收id:{}，内容:{}", sender.getId(), receiver.getId(),
                        recvInfo.getData(), f.cause());
                }
                pendingPush.decrementAndGet();
                tryComplete.run();
            });
        }
        loopFinished.set(true);
        tryComplete.run();
        // 只在所有通道写完成后汇总一次；发布确认在执行器中等待，不阻塞 Netty。
        return written.thenCompose(ignored -> CompletableFuture.allOf(
                sendResult(recvInfo, successReceivers, IMSendCode.SUCCESS, eventId),
                sendResult(recvInfo, asyncErrorReceivers, IMSendCode.UNKONW_ERROR, eventId)));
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
                transport.publish(IMRedisKey.IM_RESULT_GROUP_QUEUE, recvInfo.getServiceName(), result,
                        eventId == null ? null : eventId + ":" + sendCode.code());
            }, EXECUTOR);
        }
        return CompletableFuture.completedFuture(null);
    }
}
