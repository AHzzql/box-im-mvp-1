package com.bx.implatform.controller;

import com.bx.implatform.result.Result;
import com.bx.implatform.result.ResultUtils;
import com.bx.implatform.service.ReadPositionService;
import com.bx.implatform.session.SessionContext;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

@RestController
@RequiredArgsConstructor
public class ReadPositionController {

    private final ReadPositionService readPositionService;

    public record Query(@NotNull @Size(max = 64) List<@NotNull @Positive Long> friendIds,
                        @NotNull @Size(max = 64) List<@NotNull @Positive Long> groupIds) {}

    /** 离线期间其他终端已经读过、本机仍显示未读的会话。 */
    @PostMapping("/message/read/positions")
    public Result<ReadPositionService.Positions> positions(@RequestBody @Valid Query query) {
        return ResultUtils.success(readPositionService.find(SessionContext.getSession().getUserId(),
                query.friendIds(), query.groupIds()));
    }
}
