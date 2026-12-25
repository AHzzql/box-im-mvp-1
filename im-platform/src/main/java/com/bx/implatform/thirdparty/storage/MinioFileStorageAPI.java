package com.bx.implatform.thirdparty.storage;

import com.bx.implatform.config.props.StorageProperties;
import io.minio.*;
import lombok.extern.slf4j.Slf4j;
import org.apache.commons.lang3.StringUtils;
import org.springframework.web.multipart.MultipartFile;

import java.io.ByteArrayInputStream;
import java.io.InputStream;

/**
 * MinIO 存储实现
 */
@Slf4j
public class MinioFileStorageAPI extends AbstractFileStorageAPI {

    private final MinioClient minioClient;

    public MinioFileStorageAPI(StorageProperties props) {
        super(props);
        this.minioClient = MinioClient.builder()
            .endpoint(props.getEndpoint())
            .credentials(props.getAccessKey(), props.getSecretKey())
            .build();
    }

    @Override
    public void ensureBucket() {
        String bucketName = props.getBucketName();
        try {
            if (!minioClient.bucketExists(BucketExistsArgs.builder().bucket(bucketName).build())) {
                minioClient.makeBucket(MakeBucketArgs.builder().bucket(bucketName).build());
            } else {
                String policy = minioClient.getBucketPolicy(GetBucketPolicyArgs.builder().bucket(bucketName).build());
                if (StringUtils.isNotBlank(policy)) {
                    // 不能静默覆盖用户配置的策略。升级独立桶时须先收回原匿名读权限。
                    throw new IllegalStateException("请先确认专用 MinIO 桶为私有且没有公开策略");
                }
            }
        } catch (io.minio.errors.ErrorResponseException e) {
            if (!"NoSuchBucketPolicy".equals(e.errorResponse().code())) {
                throw new IllegalStateException("无法确认 MinIO 桶权限", e);
            }
        } catch (Exception e) {
            throw new IllegalStateException("初始化私有 MinIO 桶失败", e);
        }
    }

    @Override
    public String upload(String path, MultipartFile file) {
        String originalFilename = file.getOriginalFilename();
        if (StringUtils.isBlank(originalFilename)) {
            throw new RuntimeException("文件名为空");
        }
        String objectName = buildObjectName(originalFilename);
        try (InputStream stream = file.getInputStream()) {
            PutObjectArgs objectArgs = PutObjectArgs.builder()
                .bucket(props.getBucketName())
                .object(fullObjectKey(path, objectName))
                .stream(stream, file.getSize(), -1)
                .contentType(resolveContentType(originalFilename, file.getContentType()))
                .build();
            minioClient.putObject(objectArgs);
            return objectName;
        } catch (Exception e) {
            log.error("MinIO 上传文件失败", e);
            return null;
        }
    }

    @Override
    public String upload(String path, String name, byte[] data, String contentType) {
        String objectName = buildObjectName(name);
        try (InputStream stream = new ByteArrayInputStream(data)) {
            PutObjectArgs objectArgs = PutObjectArgs.builder()
                .bucket(props.getBucketName())
                .object(fullObjectKey(path, objectName))
                .stream(stream, data.length, -1)
                .contentType(resolveContentType(name, contentType))
                .build();
            minioClient.putObject(objectArgs);
            return objectName;
        } catch (Exception e) {
            log.error("MinIO 上传文件失败", e);
            return null;
        }
    }

    @Override
    public boolean remove(String objectKey) {
        try {
            minioClient.removeObject(
                RemoveObjectArgs.builder().bucket(props.getBucketName()).object(objectKey).build());
            return true;
        } catch (Exception e) {
            log.warn("MinIO 删除文件失败, objectKey:{}", objectKey, e);
            return false;
        }
    }

    @Override
    public boolean isExist(String objectKey) {
        try {
            minioClient.statObject(
                StatObjectArgs.builder().bucket(props.getBucketName()).object(objectKey).build());
            return true;
        } catch (io.minio.errors.ErrorResponseException e) {
            if ("NoSuchKey".equals(e.errorResponse().code()) || "NoSuchObject".equals(e.errorResponse().code())) {
                return false;
            }
            throw new IllegalStateException("无法核实存储对象",e);
        } catch (Exception e) {
            throw new IllegalStateException("无法核实存储对象",e);
        }
    }

    @Override
    public InputStream openObject(String objectKey) throws Exception {
        try {
            return minioClient.getObject(GetObjectArgs.builder().bucket(props.getBucketName()).object(objectKey).build());
        } catch (io.minio.errors.ErrorResponseException e) {
            if ("NoSuchKey".equals(e.errorResponse().code()) || "NoSuchObject".equals(e.errorResponse().code())) {
                return null;
            }
            throw e;
        }
    }

    @Override
    public byte[] getObject(String objectKey) {
        try (InputStream stream = openObject(objectKey)) {
            return stream == null ? null : stream.readAllBytes();
        } catch (Exception e) {
            log.warn("MinIO 下载文件失败, objectKey:{}", objectKey, e);
            return null;
        }
    }

    @Override
    public String resolveObjectKey(String fileUrl) {
        String marker = "/" + props.getBucketName() + "/";
        int idx = fileUrl.indexOf(marker);
        if (idx < 0) {
            return null;
        }
        return fileUrl.substring(idx + marker.length());
    }

    @Override
    public String getFileUrl(String path, String objectName) {
        return buildPathStyleUrl(path, objectName);
    }

}
