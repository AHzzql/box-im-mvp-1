package com.bx.imcommon.model;

import com.bx.imcommon.enums.IMTerminalType;
import lombok.Data;

import java.util.LinkedList;
import java.util.List;

@Data
public class IMSystemMessage<T> {


    /**
     * 显式接收者id列表。开源版按列表查询在线路由，空列表不会广播。
     */
    private List<Long> recvIds = new LinkedList<>();

    /**
     * 接收者终端类型,默认全部
     */
    private List<Integer> recvTerminals = IMTerminalType.codes();

    /**
     * 是否需要回推发送结果,默认true
     */
    private Boolean sendResult = true;

    /**
     * RabbitMQ 下同一系统事件重试须复用此标识（1 至 80 位字母、数字、点、横线或下划线）。留空视为新事件。
     * 仅用于服务间投递，不改变终端收到的消息体。
     */
    private String eventId;

    /**
     * 消息内容
     */
    private T data;


}
