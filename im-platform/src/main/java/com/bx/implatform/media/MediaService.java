package com.bx.implatform.media;

import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.bx.implatform.contant.Constant;
import com.bx.implatform.entity.FileInfo;
import com.bx.implatform.enums.FileType;
import com.bx.implatform.enums.MessageType;
import com.bx.implatform.exception.GlobalException;
import com.bx.implatform.mapper.FileInfoMapper;
import com.bx.implatform.session.SessionContext;
import com.bx.implatform.thirdparty.storage.FileStorageAPI;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.apache.commons.lang3.time.DateUtils;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.util.Date;
import java.util.List;
import java.util.Objects;

/** 物理文件可以跨账号复用，上传资格、消息可见范围和头像发布分别判断。 */
@Slf4j
@Service
@RequiredArgsConstructor
public class MediaService {
    private final JdbcTemplate jdbc;
    private final FileInfoMapper files;
    private final FileStorageAPI storage;
    private final ObjectMapper json;

    @Transactional(propagation = Propagation.MANDATORY)
    public void uploaded(FileInfo file) {
        jdbc.update("""
                INSERT INTO im_file_upload(file_id,user_id) VALUES(?,?)
                ON DUPLICATE KEY UPDATE uploaded_at=NOW(3),bound_at=NULL
                """, file.getId(), SessionContext.getSession().getUserId());
    }

    // 只登记本次新生成的对象。回滚时不能误删复用对象或提交结果未知的对象。
    public void created(String url) {
        String key = storage.resolveObjectKey(url);
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCompletion(int status) {
                if (status == STATUS_ROLLED_BACK && key != null && !storage.remove(key)) {
                    log.error("上传回滚后对象清理未完成，需核对对象键:{}", key);
                }
            }
        });
    }

    public void verify(FileInfo info) {
        if (!exists(info.getFilePath()) || (info.getCompressedPath() != null
                && !info.getFilePath().equals(info.getCompressedPath()) && !exists(info.getCompressedPath()))) {
            throw new GlobalException("文件或缩略图缺失，不能复用");
        }
    }

    private boolean exists(String url) {
        String key = storage.resolveObjectKey(url);
        return key != null && storage.isExist(key);
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public Long bindMessage(long user, Integer type, String content) {
        if (MessageType.TEXT.code().equals(type)) return null;
        boolean image = MessageType.IMAGE.code().equals(type);
        if (!image && !MessageType.FILE.code().equals(type)) throw new GlobalException("不支持该附件类型");
        JsonNode data;
        try {
            data = json.readTree(content);
        } catch (Exception e) {
            throw new GlobalException("附件格式异常");
        }
        if (data == null || !data.isObject()) throw new GlobalException("附件格式异常");
        String url = data.path(image ? "originUrl" : "url").asText(null);
        FileInfo file = bind(user, url, image ? data.path("thumbUrl").asText(null) : null, image);
        if (!image && (!data.path("size").isIntegralNumber()
                || !data.get("size").canConvertToLong() || data.get("size").longValue() != file.getFileSize())) {
            throw new GlobalException("附件大小与上传记录不符");
        }
        return file.getId();
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void avatar(long user, Long group, String url, String thumb) {
        if ((url == null) != (thumb == null)) throw new GlobalException("头像地址不完整");
        Long fileId = null;
        if ((url != null && !url.isBlank()) || (thumb != null && !thumb.isBlank())) {
            fileId = bind(user, url, thumb, true).getId();
            jdbc.update("UPDATE im_file_info SET is_permanent=1 WHERE id=?", fileId);
        }
        if (group == null) {
            jdbc.update("UPDATE im_user SET avatar_file_id=? WHERE id=?", fileId, user);
        } else {
            jdbc.update("UPDATE im_group SET avatar_file_id=? WHERE id=? AND owner_id=?", fileId, group, user);
        }
    }

    private FileInfo bind(long user, String url, String thumb, boolean image) {
        // 上传复用、发送和过期任务使用同一文件行互斥，禁止引用已领取待删的对象。
        FileInfo file = files.selectOne(Wrappers.<FileInfo>lambdaQuery()
                .eq(FileInfo::getFilePath, url).ne(FileInfo::getLifecycle, "DELETING").last("FOR UPDATE"));
        if (file == null || !allowed("SELECT EXISTS(SELECT 1 FROM im_file_upload WHERE file_id=? AND user_id=?)",
                file.getId(), user)) {
            throw new GlobalException("请先上传该附件");
        }
        int kind = (image ? FileType.IMAGE : FileType.FILE).code();
        if (!Objects.equals(url, file.getFilePath()) || file.getFileType() != kind ||
                (image && (thumb == null || !thumb.equals(file.getCompressedPath())))) {
            throw new GlobalException("附件类型或地址不匹配");
        }
        verify(file);
        jdbc.update("UPDATE im_file_upload SET bound_at=NOW(3) WHERE file_id=? AND user_id=?",file.getId(),user);
        return file;
    }

    public FileInfo readable(long user, String url, boolean avatar) {
        List<FileInfo> matches = files.selectList(Wrappers.<FileInfo>lambdaQuery()
                .and(q -> q.eq(FileInfo::getFilePath, url).or().eq(FileInfo::getCompressedPath, url))
                .ne(FileInfo::getLifecycle, "DELETING"));
        if (matches.size() != 1) return null;
        FileInfo file = matches.get(0);
        if (!url.equals(file.getFilePath()) && !url.equals(file.getCompressedPath())) return null;
        long id = file.getId();
        // 上传完成、尚未绑定时，只允许该次上传者预览。
        if (allowed("SELECT EXISTS(SELECT 1 FROM im_file_upload WHERE file_id=? AND user_id=? AND bound_at IS NULL)",
                id,user)) return file;
        if (avatar) {
            return allowed("""
                    SELECT EXISTS(SELECT 1 FROM im_user WHERE avatar_file_id=?)
                        OR EXISTS(SELECT 1 FROM im_group g JOIN im_group_member m ON m.group_id=g.id
                                  WHERE g.avatar_file_id=? AND m.user_id=? AND m.quit=0)
                    """,id,id,user) ? file : null;
        }
        Date since = DateUtils.addDays(new Date(), Math.toIntExact(-Constant.MAX_OFFLINE_MESSAGE_DAYS));
        // 按文件索引回查任一可见引用，不把正文 URL、上传时间或离线游标当作权限。
        if (allowed("""
                SELECT EXISTS(SELECT 1 FROM im_private_message p
                  WHERE p.file_id=? AND (p.send_id=? OR p.recv_id=?) AND p.send_time>=? AND p.status<>2
                    AND NOT EXISTS(SELECT 1 FROM im_message_deletion d
                      WHERE d.user_id=? AND d.chat_type=1 AND d.chat_id=IF(p.send_id=?,p.recv_id,p.send_id)
                        AND ((d.delete_type=1 AND d.message_id=p.id) OR (d.delete_type=2 AND d.message_id>=p.id))))
                """,id,user,user,since,user,user)) return file;
        return allowed("""
                SELECT EXISTS(SELECT 1 FROM im_group_message g
                  JOIN im_group_member m ON m.group_id=g.group_id AND m.user_id=?
                  WHERE g.file_id=? AND g.send_time>=? AND g.status<>2
                    AND g.send_time>=m.created_time AND (m.quit=0 OR g.send_time<=m.quit_time)
                    AND NOT EXISTS(SELECT 1 FROM im_message_deletion d
                      WHERE d.user_id=? AND d.chat_type=2 AND d.chat_id=g.group_id
                        AND ((d.delete_type=1 AND d.message_id=g.id) OR (d.delete_type=2 AND d.message_id>=g.id))))
                """,user,id,since,user) ? file : null;
    }

    private boolean allowed(String query, Object... params) {
        return Boolean.TRUE.equals(jdbc.queryForObject(query, Boolean.class, params));
    }
}
