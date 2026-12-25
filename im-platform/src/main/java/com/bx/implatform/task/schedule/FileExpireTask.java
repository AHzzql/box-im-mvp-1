package com.bx.implatform.task.schedule;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.bx.implatform.annotation.RedisLock;
import com.bx.implatform.config.props.StorageProperties;
import com.bx.implatform.contant.RedisKey;
import com.bx.implatform.entity.FileInfo;
import com.bx.implatform.service.FileService;
import com.bx.implatform.media.FileLifecycle;
import com.bx.implatform.thirdparty.storage.FileStorageAPI;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.apache.commons.lang3.StringUtils;
import org.apache.commons.lang3.time.DateUtils;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.util.Date;
import java.util.List;

/**
 * 过期文件清理任务
 *
 * @author Blue
 * @version 1.0
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class FileExpireTask {

    private final FileService fileService;
    private final FileLifecycle lifecycle;
    private final FileStorageAPI fileStorageAPI;
    private final StorageProperties storageProps;

    @RedisLock(prefixKey = RedisKey.IM_LOCK_FILE_TASK)
    @Scheduled(cron = "0 0 3 * * ?")
    public void run() {
        log.info("【定时任务】过期文件处理...");
        int batchSize = 100;
        Date minDate = DateUtils.addDays(new Date(), -storageProps.getExpireIn());
        long after = 0L;
        while (true) {
            List<FileInfo> files = loadBatch(batchSize, after, minDate);
            for (FileInfo candidate : files) {
                after = candidate.getId();
                try {
                    expire(after, minDate);
                } catch (RuntimeException e) {
                    log.error("过期文件保留待重试, id:{}",after,e);
                }
            }
            if (files.size() < batchSize) break;
        }
    }

    void expire(long id, Date minDate) {
        FileInfo file = lifecycle.claim(id, minDate);
        if (file == null || !removeObject(file.getFilePath())) return;
        String thumb = file.getCompressedPath();
        if (StringUtils.isNotBlank(thumb) && !thumb.equals(file.getFilePath()) && !removeObject(thumb)) return;
        lifecycle.complete(id);
    }

    private boolean removeObject(String url) {
        String key = fileStorageAPI.resolveObjectKey(url);
        // MinIO 删除本身幂等，不把连接异常误判为对象不存在。
        boolean removed = StringUtils.isNotBlank(key) && fileStorageAPI.remove(key);
        if (!removed) log.warn("过期对象未确认删除，保留待重试");
        return removed;
    }

    List<FileInfo> loadBatch(int size, long after, Date minDate) {
        LambdaQueryWrapper<FileInfo> wrapper = Wrappers.lambdaQuery();
        wrapper.select(FileInfo::getId);
        wrapper.eq(FileInfo::getIsPermanent, false);
        wrapper.in(FileInfo::getLifecycle, "ACTIVE","DELETING");
        wrapper.le(FileInfo::getUploadTime, minDate);
        // 先按引用索引排除已绑定文件，领取时再持行锁复核。
        wrapper.notExists("SELECT 1 FROM im_private_message p WHERE p.file_id=im_file_info.id");
        wrapper.notExists("SELECT 1 FROM im_group_message g WHERE g.file_id=im_file_info.id");
        wrapper.notExists("SELECT 1 FROM im_user u WHERE u.avatar_file_id=im_file_info.id");
        wrapper.notExists("SELECT 1 FROM im_group a WHERE a.avatar_file_id=im_file_info.id");
        wrapper.gt(FileInfo::getId, after);
        wrapper.orderByAsc(FileInfo::getId);
        wrapper.last("limit " + size);
        return fileService.list(wrapper);
    }

}
