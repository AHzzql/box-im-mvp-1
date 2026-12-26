package com.bx.implatform.delivery;

import com.bx.imclient.task.PrivateMessageResultResultTask;
import com.bx.imcommon.enums.IMSendCode;
import com.bx.imcommon.model.IMBatchSendResult;
import com.bx.imcommon.model.IMUserInfo;
import com.bx.implatform.IMPlatformApp;
import com.bx.implatform.contant.RedisKey;
import com.bx.implatform.dto.GroupMessageDTO;
import com.bx.implatform.dto.PrivateMessageDTO;
import com.bx.implatform.mapper.GroupMessageMapper;
import com.bx.implatform.service.GroupMessageService;
import com.bx.implatform.service.PrivateMessageService;
import com.bx.implatform.service.impl.OfflineMessageHeadsProbe;
import com.bx.implatform.session.UserSession;
import com.bx.implatform.util.ConvUtil;
import com.bx.implatform.vo.PrivateMessageVO;
import jakarta.servlet.http.HttpServletRequest;
import org.redisson.api.RedissonClient;
import org.springframework.boot.SpringApplication;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.data.redis.core.RedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

import java.lang.reflect.Proxy;
import java.util.List;
import java.util.UUID;

/** 仅检查栈运行。真实业务代理、两条 MySQL 连接及 Redis，所有样本主动回滚。 */
public final class TransactionProbe {
    public static void main(String[] args) {
        check("boxim-mvp-1-check".equals(System.getenv("CHECK_PROJECT")), "仅允许独立检查栈");
        try (var app = SpringApplication.run(IMPlatformApp.class, "--server.port=0")) {
            run(app);
        } finally {
            RequestContextHolder.resetRequestAttributes();
        }
    }

    private static void run(ConfigurableApplicationContext app) {
        JdbcTemplate db = app.getBean(JdbcTemplate.class);
        RedisTemplate<String,Object> cache = app.getBean("redisTemplate", RedisTemplate.class);
        RedissonClient locks = app.getBean(RedissonClient.class);
        OutboxStore outbox = app.getBean(OutboxStore.class);
        var manager = app.getBean(TransactionTemplate.class).getTransactionManager();
        var tx = new TransactionTemplate(manager);
        tx.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
        var reader = new TransactionTemplate(manager);
        reader.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        com.bx.implatform.task.schedule.MediaLifecycleProbe.verify(app, tx);
        String localId = UUID.randomUUID().toString().replace("-", "");
        String groupLocal = UUID.randomUUID().toString().replace("-", "");
        String totals = """
                SELECT (SELECT COUNT(*) FROM im_send_request WHERE local_id IN (?,?)) +
                       (SELECT COUNT(*) FROM im_private_message WHERE local_id=?) +
                       (SELECT COUNT(*) FROM im_group_message WHERE local_id=?) +
                       (SELECT COUNT(*) FROM im_message_outbox WHERE conversation_key IN (?,?))
                """;
        check(db.queryForObject("SELECT COUNT(*) FROM im_message_outbox WHERE pending=1",Integer.class)==0,
                "检查队列无未完成投递");
        String[] keys = tx.execute(status -> {
            status.setRollbackOnly();
            long a = user(db, "a" + localId);
            long b = user(db, "b" + localId);
            db.update("INSERT INTO im_friend(user_id,friend_id,friend_nick_name) VALUES(?,?,'乙'),(?,?,'甲')",a,b,b,a);
            db.update("INSERT INTO im_group(name,owner_id) VALUES('检查组',?)", a);
            long group = db.queryForObject("SELECT LAST_INSERT_ID()", Long.class);
            db.update("INSERT INTO im_group_member(group_id,user_id,version) VALUES(?,?,1),(?,?,2)",group,a,group,b);
            session(a);
            PrivateMessageDTO direct = new PrivateMessageDTO();
            direct.setLocalId(localId);
            direct.setType(0);
            direct.setRecvId(b);
            direct.setContent("事务内私聊");
            var message = app.getBean(PrivateMessageService.class).sendMessage(direct);
            GroupMessageDTO room = new GroupMessageDTO();
            room.setGroupId(group);
            room.setType(0);
            room.setLocalId(groupLocal);
            room.setContent("事务内群聊");
            var groupMessage = app.getBean(GroupMessageService.class).sendMessage(room);
            String conv = ConvUtil.buildConvKey(a,b);
            Object[] params = {localId,groupLocal,localId,groupLocal,"P:"+conv,"G:"+group};
            check(db.queryForObject(totals, Integer.class, params) == 6, "事务内两组请求、消息、投递记录齐全");
            reader.executeWithoutResult(ignored ->
                    check(db.queryForObject(totals, Integer.class, params) == 0, "第二连接不可见未提交记录"));
            check(locks.getLock(RedisKey.IM_LOCK_PRIVATE_MESSAGE_SAVE+":"+conv).isHeldByCurrentThread(),
                    "外层事务完成前仍持有原会话锁");
            verifyResults(app, db, message, a, b);
            String readKey = RedisKey.IM_PRIVATE_READED_POSITION + ":" + a + ":" + b;
            String readLock = RedisKey.IM_LOCK_PRIVATE_READ + ":" + a + ":" + b;
            db.update("UPDATE im_private_message SET status=1 WHERE id=?", message.getId());
            session(b);
            app.getBean(PrivateMessageService.class).readedMessage(a, message.getId());
            session(a);
            check(db.queryForObject("SELECT status FROM im_private_message WHERE id=?", Integer.class, message.getId()) == 3,
                    "同一事务能看到已读状态");
            check(!cache.hasKey(readKey) && locks.getLock(readLock).isHeldByCurrentThread(),
                    "提交前不推进已读缓存且保持方向锁");
            OfflineMessageHeadsProbe.verify(db, app.getBean(GroupMessageMapper.class), group, groupMessage.getId());

            // 只领取本连接的未提交样本，不向外发送消息。
            var work = outbox.claim();
            check(work != null && work.number() == 1, "领取事件");
            var stale = new OutboxStore.Attempt(work.id(),work.eventId(),"old",work.group(),work.payload(),1);
            check(!outbox.finish(stale,true), "失效尝试标识不能回写");
            check(outbox.finish(work,true) && !outbox.finish(work,true), "同一完成操作只生效一次");
            verifyHeadAndLease(db, outbox, work);
            String privateKey = RedisKey.IM_PRIVATE_MESSAGE_MAX_ID + ":" + conv;
            String groupKey = RedisKey.IM_GROUP_MESSAGE_MAX_ID + ":" + group;
            check(!cache.hasKey(privateKey) && !cache.hasKey(groupKey), "提交前不发布末条缓存");
            return new String[]{conv,Long.toString(group),privateKey,groupKey,readKey,readLock};
        });
        check(db.queryForObject(totals,Integer.class,localId,groupLocal,localId,groupLocal,"P:"+keys[0],"G:"+keys[1]) == 0,
                "回滚后请求、消息、投递记录全部消失");
        check(!cache.hasKey(keys[2]) && !cache.hasKey(keys[3]), "回滚后仍无末条缓存");
        check(!cache.hasKey(keys[4]) && !locks.getLock(keys[5]).isLocked(), "回滚不推进已读缓存且释放方向锁");
        check(!locks.getLock(RedisKey.IM_LOCK_PRIVATE_MESSAGE_SAVE+":"+keys[0]).isLocked()
                && !locks.getLock(RedisKey.IM_LOCK_GROUP_MESSAGE_SAVE+":"+keys[1]).isLocked(), "回滚后两把会话锁已释放");
    }

    private static void verifyHeadAndLease(JdbcTemplate db, OutboxStore outbox, OutboxStore.Attempt completed) {
        // 仅在回滚事务内构造后继与到期租约。没有停服、断网、向队列注入失败事件。
        var next = outbox.claim();
        check(next != null && next.group() != completed.group(), "另一会话可独立领取");
        String kind = next.group() ? "group" : "private";
        String idColumn = kind + "_message_id";
        String sql = next.group()
                ? "INSERT INTO im_group_message(group_id,seq_no,send_id,type) SELECT m.group_id,m.seq_no+2,m.send_id,0"
                : "INSERT INTO im_private_message(conv_key,seq_no,send_id,recv_id,type,status) SELECT m.conv_key,m.seq_no+2,m.send_id,m.recv_id,0,0";
        db.update(sql + " FROM im_" + kind + "_message m JOIN im_message_outbox o ON o." + idColumn + "=m.id WHERE o.id=?",next.id());
        long child = db.queryForObject("SELECT LAST_INSERT_ID()",Long.class);
        db.update("INSERT INTO im_message_outbox(event_id,conversation_key,seq_no,payload," + idColumn + ") " +
                "SELECT UUID(),conversation_key,seq_no+2,JSON_ARRAY(),? FROM im_message_outbox WHERE id=?",child,next.id());
        outbox.expireLeases();
        check(db.queryForObject("SELECT COUNT(*) FROM im_message_outbox WHERE id=? AND status='CLAIMED' "
                + "AND attempt_id=? AND attempts=1", Integer.class, next.id(), next.token()) == 1,
                "回收扫描不改写在途租约与尝试次数");
        check(outbox.claim() == null, "前序持有租约时后继不可超车");
        db.update("UPDATE im_message_outbox SET lease_until=NOW(3)-INTERVAL 1 SECOND WHERE id=?", next.id());
        outbox.expireLeases();
        var reissued = outbox.claim();
        check(reissued.id() == next.id() && reissued.number() == 2 && !reissued.token().equals(next.token()),
                "租约到期复用事件、换尝试标识");
        check(!outbox.finish(next,true) && outbox.finish(reissued,false), "迟到确认不能覆盖重新领取的结果");
        var tail = outbox.claim();
        check(tail != null && tail.id() > next.id(), "前序完成后允许序号有间隔的后继");
        check(outbox.retry(tail,new IllegalStateException("仅测试状态迁移")) && outbox.claim()==null,
                "退避期间不能立即重复领取");
    }

    private static void verifyResults(ConfigurableApplicationContext app, JdbcTemplate db,
                                      PrivateMessageVO message, long sender, long receiver) {
        var task = app.getBean(PrivateMessageResultResultTask.class);
        IMBatchSendResult<Object> result = new IMBatchSendResult<>();
        result.setData(message);
        result.setSender(new IMUserInfo(sender, 0));
        result.setCode(IMSendCode.SUCCESS.code());
        result.setReceivers(List.of(new IMUserInfo(sender,1)));
        String sql = "SELECT status FROM im_private_message WHERE id=?";
        task.onMessage(List.of(result));
        check(db.queryForObject(sql,Integer.class,message.getId()) == 0, "本人其他终端不能冒充接收方送达");
        result.setReceivers(List.of(new IMUserInfo(receiver,0),new IMUserInfo(receiver,1)));
        task.onMessage(List.of(result,result));
        check(db.queryForObject(sql,Integer.class,message.getId()) == 1, "多终端重复成功结果合并");
        for (int state : List.of(2,3)) {
            db.update("UPDATE im_private_message SET status=? WHERE id=?",state,message.getId());
            task.onMessage(List.of(result));
            check(db.queryForObject(sql,Integer.class,message.getId()) == state, "迟到结果不覆盖状态 " + state);
        }
    }

    private static long user(JdbcTemplate db, String name) {
        db.update("INSERT INTO im_user(user_name,nick_name,password) VALUES(?,'测试','-')",name);
        return db.queryForObject("SELECT LAST_INSERT_ID()",Long.class);
    }

    private static void session(long user) {
        UserSession session = new UserSession();
        session.setUserId(user);
        session.setTerminal(0);
        // 仅提供 SessionContext 所读的请求属性，不开放测试接口。
        HttpServletRequest request = (HttpServletRequest) Proxy.newProxyInstance(
                TransactionProbe.class.getClassLoader(), new Class<?>[]{HttpServletRequest.class},
                (proxy, method, args) -> "getAttribute".equals(method.getName()) && "session".equals(args[0]) ? session : null);
        RequestContextHolder.setRequestAttributes(new ServletRequestAttributes(request));
    }

    private static void check(boolean ok, String label) {
        if (!ok) throw new AssertionError(label);
        System.out.println("PASS " + label);
    }
}
