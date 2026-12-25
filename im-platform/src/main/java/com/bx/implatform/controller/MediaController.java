package com.bx.implatform.controller;

import com.bx.implatform.config.props.StorageProperties;
import com.bx.implatform.entity.FileInfo;
import com.bx.implatform.enums.FileType;
import com.bx.implatform.media.MediaService;
import com.bx.implatform.session.SessionContext;
import com.bx.implatform.thirdparty.storage.FileStorageAPI;
import com.bx.implatform.util.FileUtil;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpServletRequest;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ContentDisposition;
import org.springframework.http.MediaTypeFactory;
import org.springframework.web.bind.annotation.*;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;

@Slf4j
@RestController
@RequiredArgsConstructor
public class MediaController {
    private final MediaService media;
    private final FileStorageAPI storage;
    private final StorageProperties props;

    // 沿用原版地址；先通过 AuthInterceptor，再从数据库确认当前用户可见的一条真实引用。
    @GetMapping("/box-im/{folder}/{day}/{name}")
    public void download(@PathVariable String folder, @PathVariable String day, @PathVariable String name,
                         @RequestParam(defaultValue = "false") boolean avatar, HttpServletRequest request, HttpServletResponse res) {
        res.setHeader("Cache-Control","private, no-store");
        res.setHeader("X-Content-Type-Options","nosniff");
        res.setHeader("Content-Security-Policy","default-src 'none'; sandbox");
        if ((!folder.equals(props.getFilePath()) && !folder.equals(props.getImagePath())) ||
                !day.matches("[0-9]{8}")) {
            res.setStatus(404);
            return;
        }
        String url = storage.getFileUrl(folder,day + "/" + name);
        FileInfo file = media.readable(SessionContext.getSession().getUserId(),url,avatar);
        if (file == null) {
            res.setStatus(403);
            return;
        }
        String key = storage.resolveObjectKey(url);
        try (InputStream in = storage.openObject(key)) {
            if (in == null) {
                res.setStatus(404);
                return;
            }
            if (FileType.IMAGE.code().equals(file.getFileType()) && FileUtil.isImage(name)) {
                res.setContentType(MediaTypeFactory.getMediaType(name).map(Object::toString).orElse("application/octet-stream"));
            } else {
                res.setContentType("application/octet-stream");
                String safe = file.getFileName().replaceAll("[\\p{Cntrl}/\\\\]", "_");
                res.setHeader("Content-Disposition",ContentDisposition.attachment().filename(safe, StandardCharsets.UTF_8).build().toString());
            }
            if (!"HEAD".equals(request.getMethod())) in.transferTo(res.getOutputStream());
        } catch (Exception e) {
            log.warn("读取附件失败, fileId:{}", file.getId(),e);
            if (!res.isCommitted()) {
                res.resetBuffer();
                res.setStatus(503);
            }
        }
    }
}
