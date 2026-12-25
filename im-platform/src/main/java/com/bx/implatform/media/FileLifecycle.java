package com.bx.implatform.media;

import com.bx.implatform.entity.FileInfo;
import com.bx.implatform.mapper.FileInfoMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.util.Date;

/** 先持久化删除意图，再调用对象存储。故障时下次按原对象键继续。 */
@Service
@RequiredArgsConstructor
public class FileLifecycle {
    private final JdbcTemplate jdbc;
    private final FileInfoMapper files;

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public FileInfo claim(long id, Date cutoff) {
        if (jdbc.queryForList("""
                SELECT id FROM im_file_info WHERE id=? AND lifecycle IN ('ACTIVE','DELETING')
                    AND is_permanent=0 AND upload_time<=? FOR UPDATE
                """,Long.class,id,cutoff).isEmpty()) return null;
        // 与发送和复用共用文件行锁。对消息仍有引用的文件不根据单方删除或上传时间推断过期。
        if (Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM im_private_message WHERE file_id=?)
                    OR EXISTS(SELECT 1 FROM im_group_message WHERE file_id=?)
                    OR EXISTS(SELECT 1 FROM im_user WHERE avatar_file_id=?)
                    OR EXISTS(SELECT 1 FROM im_group WHERE avatar_file_id=?)
                """, Boolean.class,id,id,id,id))) return null;
        jdbc.update("UPDATE im_file_info SET lifecycle='DELETING' WHERE id=?",id);
        return files.selectById(id);
    }

    public void complete(long id) {
        jdbc.update("DELETE FROM im_file_info WHERE id=? AND lifecycle='DELETING'",id);
    }
}
