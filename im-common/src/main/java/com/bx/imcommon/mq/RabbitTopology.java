package com.bx.imcommon.mq;

import org.springframework.amqp.core.BindingBuilder;
import org.springframework.amqp.core.Declarable;
import org.springframework.amqp.core.Declarables;
import org.springframework.amqp.core.DirectExchange;
import org.springframework.amqp.core.Queue;
import org.springframework.amqp.core.QueueBuilder;
import org.springframework.amqp.rabbit.connection.ConnectionFactory;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.util.ArrayList;
import java.util.List;

@Configuration
@ConditionalOnExpression(ChatRoutes.ENABLED)
public class RabbitTopology {
    @Bean
    public Declarables chatQueues(ChatRoutes routes, ConnectionFactory connection, RabbitTemplate template) {
        if (!connection.isPublisherConfirms() || !connection.isPublisherReturns()) {
            throw new IllegalStateException("聊天队列必须开启关联发布确认和不可路由退回");
        }
        template.setMandatory(true);
        DirectExchange push = new DirectExchange(ChatRoutes.PUSH);
        DirectExchange result = new DirectExchange(ChatRoutes.RESULT);
        DirectExchange dead = new DirectExchange(ChatRoutes.DEAD);
        List<Declarable> topology = new ArrayList<>(List.of(push, result, dead));
        for (String name : routes.pushNames()) declare(topology, push, dead, name);
        for (String name : routes.resultNames()) declare(topology, result, dead, name);
        return new Declarables(topology);
    }

    private void declare(List<Declarable> topology, DirectExchange exchange, DirectExchange dead, String name) {
        Queue quarantine = QueueBuilder.durable(name + ".dead").quorum().build();
        Queue queue = QueueBuilder.durable(name).quorum().singleActiveConsumer()
                .withArgument("x-delivery-limit", 5)
                .withArgument("x-overflow", "reject-publish")
                .withArgument("x-dead-letter-strategy", "at-least-once")
                .deadLetterExchange(dead.getName()).deadLetterRoutingKey(name).build();
        topology.add(quarantine);
        topology.add(BindingBuilder.bind(quarantine).to(dead).with(name));
        topology.add(queue);
        topology.add(BindingBuilder.bind(queue).to(exchange).with(name));
    }
}
