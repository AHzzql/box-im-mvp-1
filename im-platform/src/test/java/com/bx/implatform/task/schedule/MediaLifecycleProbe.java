package com.bx.implatform.task.schedule;

import com.bx.implatform.config.props.StorageProperties;
import com.bx.implatform.media.FileLifecycle;
import com.bx.implatform.media.MediaService;
import com.bx.implatform.thirdparty.storage.FileStorageAPI;
import org.apache.commons.lang3.time.DateUtils;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.Date;
import java.util.UUID;
import java.util.Objects;

/** 只操作本次生成的对象和行，绝不调用扫描全库的定时入口。 */
public final class MediaLifecycleProbe {

    public static void verify(ConfigurableApplicationContext app, TransactionTemplate tx) {
        if (!"boxim-mvp-1-check".equals(System.getenv("CHECK_PROJECT"))) throw new IllegalStateException();
        var db = app.getBean(JdbcTemplate.class);
        var lifecycle = app.getBean(FileLifecycle.class);
        var task = app.getBean(FileExpireTask.class);
        var storage = app.getBean(FileStorageAPI.class);
        var config = app.getBean(StorageProperties.class);
        Date cutoff = DateUtils.addDays(new Date(), -config.getExpireIn());
        String path = config.getImagePath();
        String tag = UUID.randomUUID().toString().replace("-", "");
        byte[] bytes = tag.getBytes();
        String rolledBack = tx.execute(status -> {
            String key = Objects.requireNonNull(storage.upload(path, "rollback.bin", bytes, "application/octet-stream"));
            String url = storage.getFileUrl(path, key);
            app.getBean(MediaService.class).created(url);
            status.setRollbackOnly();
            return storage.resolveObjectKey(url);
        });
        check(!storage.isExist(rolledBack), "回滚清理本次新建对象");

        String origin = storage.getFileUrl(path, Objects.requireNonNull(storage.upload(path, "origin.bin", bytes, "application/octet-stream")));
        String thumb = storage.getFileUrl(path, Objects.requireNonNull(storage.upload(path, "thumb.bin", bytes, "application/octet-stream")));
        db.update("""
                INSERT INTO im_file_info(file_name,file_path,compressed_path,file_size,file_type,md5,lifecycle)
                VALUES('lifecycle.bin',?,?,?,1,?,'ACTIVE')
                """,origin,thumb,bytes.length,tag);
        long id = db.queryForObject("SELECT id FROM im_file_info WHERE file_path=?", Long.class,origin);
        check(lifecycle.claim(id,cutoff)==null, "新文件不会过期");
        db.update("UPDATE im_file_info SET upload_time=? WHERE id=?",DateUtils.addDays(cutoff,-1),id);
        tx.executeWithoutResult(status -> {
            status.setRollbackOnly();
            db.update("UPDATE im_file_info SET is_permanent=1 WHERE id=?",id);
            check(lifecycle.claim(id,cutoff)==null,"保护永久对象");
            db.update("UPDATE im_file_info SET is_permanent=0, lifecycle='LEGACY' WHERE id=?",id);
            check(lifecycle.claim(id,cutoff)==null,"保护未核实存量");
            db.update("UPDATE im_file_info SET lifecycle='ACTIVE' WHERE id=?",id);
            db.update("INSERT INTO im_user(user_name,nick_name,password,avatar_file_id) VALUES(?, '检查', '-',?)",tag,id);
            check(lifecycle.claim(id,cutoff)==null,"有头像引用时不可领取");
            long a = db.queryForObject("SELECT LAST_INSERT_ID()",Long.class);
            db.update("UPDATE im_user SET avatar_file_id=NULL WHERE id=?",a);
            db.update("INSERT INTO im_user(user_name,nick_name,password) VALUES(?, '检查乙', '-')",UUID.randomUUID().toString().replace("-", ""));
            long b = db.queryForObject("SELECT LAST_INSERT_ID()",Long.class);
            db.update("INSERT INTO im_friend(user_id,friend_id,friend_nick_name) VALUES(?,?,'乙')",a,b);
            db.update("""
                    INSERT INTO im_private_message(conv_key,seq_no,send_id,recv_id,type,status,file_id)
                    VALUES(?,1,?,?,1,2,?)
                    """,a+"_"+b,a,b,id);
            check(lifecycle.claim(id,cutoff)==null,"私聊撤回仍不擅删对象");
            db.update("DELETE FROM im_private_message WHERE send_id=? AND recv_id=? AND file_id=?",a,b,id);
            db.update("INSERT INTO im_group(name,owner_id) VALUES('检查群',?)",a);
            long group = db.queryForObject("SELECT LAST_INSERT_ID()",Long.class);
            db.update("INSERT INTO im_group_member(group_id,user_id,version) VALUES(?,?,1)",group,a);
            db.update("INSERT INTO im_group_message(group_id,seq_no,send_id,type,file_id) VALUES(?,1,?,1,?)",group,a,id);
            check(lifecycle.claim(id,cutoff)==null,"群消息引用不可领取");
            check(task.loadBatch(1,id-1,cutoff).stream().noneMatch(f -> f.getId()==id), "批量扫描过滤已绑定文件");
        });
        check(task.loadBatch(1,id-1,cutoff).get(0).getId()==id, "过期孤立文件可领取");
        check(lifecycle.claim(id,cutoff)!=null, "删除意图已持久化");
        task.expire(id,cutoff);
        task.expire(id,cutoff);
        check(!storage.isExist(storage.resolveObjectKey(origin)) && !storage.isExist(storage.resolveObjectKey(thumb))
                && db.queryForObject("SELECT COUNT(*) FROM im_file_info WHERE id=?",Integer.class,id)==0,
                "复领、删除原图和独立缩略图、重复执行");
    }

    private static void check(boolean passed,String desc) {
        if (!passed) throw new AssertionError(desc);
        System.out.println("PASS " + desc);
    }
}
