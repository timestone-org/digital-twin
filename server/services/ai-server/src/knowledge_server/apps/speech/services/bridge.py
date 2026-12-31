"""提供客户端连接与语音识别服务之间的会话中继编排。设计见 ADR-0038。"""

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from time import monotonic
from typing import Protocol

from knowledge_server.apps.speech.errors import (
    AsrUnavailable,
    SpeechBadFrame,
    SpeechRelayFailed,
)
from knowledge_server.apps.speech.services.protocol import (
    ACTION_CANCEL,
    ACTION_STOP,
    CLOSE_ASR_UNAVAILABLE,
    CLOSE_BAD_FRAME,
    CLOSE_INTERNAL_ERROR,
    CLOSE_NORMAL,
    STAGE_FINAL,
    Transcript,
    client_action,
    done_frame,
    error_frame,
    ready_frame,
    transcript_frame,
)
from lib.errors import AppError
from lib.logging import get_logger

_logger = get_logger("knowledge.speech.bridge")

RECV_POLL_S = 1.0  # 流式收帧轮询间隔秒数

type ClientFrame = bytes | str
Clock = Callable[[], float]


class BrowserGone(Exception):
    """客户端连接已断开异常。"""


class BrowserSocket(Protocol):
    """中继依赖的客户端连接抽象接口。"""

    async def receive(self) -> ClientFrame:
        """接收客户端消息帧。"""
        ...

    async def send_json(self, message: dict[str, object]) -> None:
        """向客户端发送结构化消息。

        Args: message。
        """
        ...

    async def close(self, code: int) -> None:
        """按关闭码断开客户端连接。

        Args: code。
        """
        ...


class AsrLeg(Protocol):
    """中继依赖的语音识别上游连接抽象接口。"""

    async def send_audio(self, pcm: bytes) -> None:
        """向识别服务发送音频数据。

        Args: pcm。
        """
        ...

    async def finish(self) -> None:
        """通知识别服务音频输入结束。"""
        ...

    async def next_transcript(self, *, timeout_s: float) -> Transcript | None:
        """等待并获取下一段转写结果。

        Args: timeout_s。
        """
        ...

    def transcript(self) -> str:
        """获取当前累计的完整转写文本。"""
        ...

    async def aclose(self) -> None:
        """关闭语音识别上游连接。"""
        ...


OpenLeg = Callable[[], Awaitable[AsrLeg]]


@dataclass(frozen=True)
class RelayLimits:
    """定义语音会话中继的各项时限配置。"""

    # 结束输入后等待终稿的超时秒数
    final_timeout_s: float
    # 客户端无帧空闲超时秒数
    idle_timeout_s: float
    # 单次语音输入最长持续秒数
    max_utterance_s: float
    poll_s: float = RECV_POLL_S


async def relay(
    socket: BrowserSocket,
    open_leg: OpenLeg,
    limits: RelayLimits,
    *,
    clock: Clock = monotonic,
) -> None:
    """执行单条客户端语音连接的中继会话。

    Args: socket, open_leg, limits, clock。
    """
    await _Relay(socket, limits, clock).run(open_leg)


class _Relay:
    """管理单次语音会话中继的状态与生命周期。"""

    def __init__(
        self, socket: BrowserSocket, limits: RelayLimits, clock: Clock
    ) -> None:
        """初始化单次语音会话中继状态。

        Args: socket, limits, clock。
        """
        self._socket = socket
        self._limits = limits
        self._clock = clock
        self._utterance_deadline_s = clock() + limits.max_utterance_s
        self._final_deadline_s: float | None = None

    async def run(self, open_leg: OpenLeg) -> None:
        """建立识别连接并执行会话中继流程。

        Args: open_leg。
        """
        try:
            leg = await open_leg()
        except AsrUnavailable as error:
            await self._fail(error, CLOSE_ASR_UNAVAILABLE)
            return
        try:
            await self._serve(leg)
        finally:
            await leg.aclose()

    async def _serve(self, leg: AsrLeg) -> None:
        """在已建立的识别连接上驱动客户端会话。

        Args: leg。
        """
        try:
            await self._socket.send_json(ready_frame())
            self._utterance_deadline_s = (
                self._clock() + self._limits.max_utterance_s
            )
            code = await self._pump(leg)
        except BrowserGone:
            return
        except AsrUnavailable as error:
            _logger.warning(
                "speech_asr_dropped", "语音识别那条腿断了", error=error
            )
            await self._fail(error, CLOSE_ASR_UNAVAILABLE)
            return
        except Exception as error:
            _logger.error("speech_relay_failed", "中继自己出错", error=error)
            await self._fail(
                SpeechRelayFailed("语音中继出错了"), CLOSE_INTERNAL_ERROR
            )
            return
        await self._close(code)

    async def _pump(self, leg: AsrLeg) -> int:
        """并发驱动上下行消息转发并确定关闭码。

        Args: leg。
        """
        up = asyncio.create_task(self._pump_up(leg))
        down = asyncio.create_task(self._pump_down(leg))
        try:
            done, _pending = await asyncio.wait(
                {up, down}, return_when=asyncio.FIRST_COMPLETED
            )
            if down in done:
                return down.result()
            code = up.result()
            return code if code is not None else await down
        finally:
            for task in (up, down):
                task.cancel()
            await asyncio.gather(up, down, return_exceptions=True)

    async def _pump_up(self, leg: AsrLeg) -> int | None:
        """转发客户端上行音频与控制帧。

        Args: leg。
        """
        while True:
            frame = await self._receive()
            if frame is None:
                return CLOSE_NORMAL
            if isinstance(frame, str):
                return await self._act(leg, frame)
            if self._clock() >= self._utterance_deadline_s:
                _logger.info(
                    "speech_utterance_capped", "一句话到了上限，按 stop 处理"
                )
                await self._finish(leg)
                return None
            await leg.send_audio(frame)

    async def _receive(self) -> ClientFrame | None:
        """在空闲时限内接收一帧客户端消息。"""
        try:
            async with asyncio.timeout(self._limits.idle_timeout_s):
                return await self._socket.receive()
        except TimeoutError:
            _logger.info("speech_browser_idle", "浏览器不再送帧，按离开处理")
            return None

    async def _act(self, leg: AsrLeg, raw: str) -> int | None:
        """处理客户端控制动作帧。

        Args: leg, raw。
        """
        action = client_action(raw)
        if action == ACTION_CANCEL:
            return CLOSE_NORMAL
        if action == ACTION_STOP:
            await self._finish(leg)
            return None
        bad = SpeechBadFrame("认不出这一帧：只收 stop 与 cancel")
        await self._socket.send_json(error_frame(bad.code, bad.message))
        return CLOSE_BAD_FRAME

    async def _finish(self, leg: AsrLeg) -> None:
        """进入收口阶段并通知识别连接结束输入。

        Args: leg。
        """
        self._final_deadline_s = self._clock() + self._limits.final_timeout_s
        await leg.finish()

    async def _pump_down(self, leg: AsrLeg) -> int:
        """转发识别服务下行转写结果并在结束时通知完成。

        Args: leg。
        """
        while True:
            got = await leg.next_transcript(timeout_s=self._recv_timeout_s())
            if got is not None:
                await self._socket.send_json(transcript_frame(got))
                if got.stage == STAGE_FINAL and self._is_finishing:
                    break
                continue
            if not self._is_finishing:
                continue
            if self._recv_timeout_s() > 0:
                continue
            _logger.info("speech_final_timed_out", "等终稿超时，以手头的当终稿")
            final = Transcript(stage=STAGE_FINAL, text=leg.transcript())
            await self._socket.send_json(transcript_frame(final))
            break
        await self._socket.send_json(done_frame())
        return CLOSE_NORMAL

    @property
    def _is_finishing(self) -> bool:
        """判断当前会话是否已进入等待终稿阶段。"""
        return self._final_deadline_s is not None

    def _recv_timeout_s(self) -> float:
        """计算当前等待下一帧转写结果的超时秒数。"""
        if self._final_deadline_s is None:
            return self._limits.poll_s
        return max(self._final_deadline_s - self._clock(), 0.0)

    async def _fail(self, error: AppError, code: int) -> None:
        """向客户端发送错误消息并关闭连接。

        Args: error, code。
        """
        try:
            await self._socket.send_json(error_frame(error.code, error.message))
            await self._socket.close(code)
        except BrowserGone:
            return

    async def _close(self, code: int) -> None:
        """按指定状态码安全关闭客户端连接。

        Args: code。
        """
        try:
            await self._socket.close(code)
        except BrowserGone:
            return
