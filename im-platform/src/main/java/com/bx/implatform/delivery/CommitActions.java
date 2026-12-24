package com.bx.implatform.delivery;

import lombok.extern.slf4j.Slf4j;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/** 只用于缓存、唤醒及原版可从通讯录恢复的通知；不能替代持久化发件箱。 */
@Slf4j
public final class CommitActions {
    private CommitActions() {}

    public static void afterCommit(Runnable action) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()) {
            action.run();
            return;
        }
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                try {
                    action.run();
                } catch (RuntimeException ex) {
                    // 此时数据库已提交，不能向发送者误报为写入失败。
                    log.error("提交后操作失败", ex);
                }
            }
        });
    }
}
