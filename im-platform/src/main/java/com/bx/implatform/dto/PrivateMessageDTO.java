package com.bx.implatform.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import lombok.Data;
import org.hibernate.validator.constraints.Length;

@Data
@Schema(description = "私聊消息DTO")
public class PrivateMessageDTO {

    @NotBlank(message = "本地消息id不可为空")
    @Length(max = 32, message = "本地消息id长度不得大于32")
    @Schema(description = "本地消息id,前端通过雪花算法生成")
    private String localId;

    @NotNull(message = "接收用户id不可为空")
    @Schema(description = "接收用户id")
    private Long recvId;

    @Length(max = 1024, message = "内容长度不得大于1024")
    @NotEmpty(message = "发送内容不可为空")
    @Schema(description = "发送内容")
    private String content;

    @NotNull(message = "消息类型不可为空")
    @Min(value = 0, message = "仅支持文字、图片和文件消息")
    @Max(value = 2, message = "仅支持文字、图片和文件消息")
    @Schema(description = "消息类型 0:文字 1:图片 2:文件")
    private Integer type;

}
