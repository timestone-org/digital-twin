"""提供 FunASR 语音识别上游连接、消息编解码与转写拼接能力。设计见 ADR-0038。"""

import asyncio
import json
from dataclasses import dataclass, field
from typing import cast

from pydantic import SecretStr
from websockets.asyncio.client import ClientConnection
from websockets.exceptions import WebSocketException

from knowledge_server.apps.speech.errors import AsrUnavailable
from knowledge_server.apps.speech.services.protocol import (
    STAGE_FINAL,
    STAGE_PARTIAL,
    Transcript,
)
from lib.logging import get_logger
from llmcore.funasr import funasr_connection

_logger = get_logger("knowledge.speech.funasr")

MODE_2PASS = "2pass"  # 双阶段识别模式
SAMPLE_RATE = 16_000  # 音频采样率 Hz
BYTES_PER_SAMPLE = 2  # 单采样字节数
FRAME_BYTES = SAMPLE_RATE * BYTES_PER_SAMPLE * 60 // 1000  # 单帧音频字节数
TAIL_SILENCE_S = 3.0  # 默认尾部静音时长秒数
SEND_TIMEOUT_S = 5.0  # 单次发送超时秒数
OFFLINE_SUFFIX = "offline"  # 离线整句模式后缀

ASR_UNREACHABLE = "这套部署的语音识别此刻不可用"  # 识别服务不可达提示
ASR_DROPPED = "语音识别服务中途断开了"  # 识别连接中断提示


@dataclass(frozen=True)
class FunAsrConfig:
    """FunASR 语音识别连接配置。"""

    url: str
    hotwords: str = ""
    connect_timeout_s: float = 5.0
    tail_silence_s: float = TAIL_SILENCE_S
    api_key: SecretStr | None = None


@dataclass(frozen=True)
class AsrFrame:
    """FunASR 返回的单帧识别结果。"""

    mode: str
    text: str
    is_final: bool


@dataclass
class Stitcher:
    """将流式增量结果与离线整句结果合成为完整转写文本。"""

    committed: list[str] = field(default_factory=list[str])
    pending: str = ""
    is_ending: bool = False

    def absorb(self, frame: AsrFrame) -> Transcript:
        """合入一帧识别结果并返回当前完整转写。

        Args: frame。
        """
        if frame.mode.endswith(OFFLINE_SUFFIX):
            self.committed.append(frame.text)
            self.pending = ""
            is_final = frame.is_final or self.is_ending
            stage = STAGE_FINAL if is_final else STAGE_PARTIAL
        else:
            self.pending += frame.text
            stage = STAGE_PARTIAL
        return Transcript(stage=stage, text=self.text())

    def text(self) -> str:
        """返回当前累计的完整转写文本。"""
        return "".join(self.committed) + self.pending


def init_message(config: FunAsrConfig, wav_name: str) -> dict[str, object]:
    """构建语音识别会话初始化消息。

    Args: config, wav_name。
    """
    return {
        "mode": MODE_2PASS,
        "chunk_size": [5, 10, 5],
        "chunk_interval": 10,
        "wav_name": wav_name,
        "is_speaking": True,
        "wav_format": "pcm",
        "audio_fs": SAMPLE_RATE,
        "hotwords": config.hotwords,
        "itn": True,
    }


def silence_bytes(seconds: float) -> bytes:
    """生成指定时长的静音音频字节序列。

    Args: seconds。
    """
    return bytes(int(SAMPLE_RATE * BYTES_PER_SAMPLE * seconds))


def parse_frame(raw: str | bytes) -> AsrFrame | None:
    """解析语音识别服务返回的原始帧数据。

    Args: raw。
    """
    try:
        parsed = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(parsed, dict):
        return None
    fields = cast("dict[str, object]", parsed)
    mode = fields.get("mode")
    text = fields.get("text", "")
    if not isinstance(mode, str) or not isinstance(text, str):
        return None
    return AsrFrame(
        mode=mode, text=text, is_final=bool(fields.get("is_final", False))
    )


async def open_leg(config: FunAsrConfig, *, wav_name: str) -> "FunAsrLeg":
    """建立语音识别上游连接并完成会话初始化。

    Args: config, wav_name。
    """
    try:
        connection = await funasr_connection(
            config.url,
            config.api_key,
            timeout_s=config.connect_timeout_s,
        )
    except (OSError, WebSocketException) as error:
        _logger.warning(
            "speech_asr_connect_failed",
            "连不上语音识别服务",
            error_type=type(error).__name__,
        )
        raise AsrUnavailable(ASR_UNREACHABLE) from None
    leg = FunAsrLeg(connection, tail_silence_s=config.tail_silence_s)
    try:
        await leg.send_text(json.dumps(init_message(config, wav_name)))
    except BaseException:
        try:
            await leg.aclose()
        except BaseException as cleanup_error:
            _logger.warning(
                "speech_asr_init_cleanup_failed",
                "语音连接初始化失败后的关闭也失败",
                error_type=type(cleanup_error).__name__,
            )
        raise
    return leg


class FunAsrLeg:
    """已初始化的 FunASR 语音识别上游连接。"""

    def __init__(
        self,
        connection: ClientConnection,
        *,
        tail_silence_s: float = TAIL_SILENCE_S,
    ) -> None:
        """初始化语音识别上游连接实例。

        Args: connection, tail_silence_s。
        """
        self._connection = connection
        self._tail = silence_bytes(tail_silence_s)
        self._stitcher = Stitcher()

    async def send_audio(self, pcm: bytes) -> None:
        """发送一帧音频数据至识别服务。

        Args: pcm。
        """
        await self._send(pcm)

    async def send_text(self, text: str) -> None:
        """发送一帧控制文本消息至识别服务。

        Args: text。
        """
        await self._send(text)

    async def finish(self) -> None:
        """补发尾部静音并通知识别服务输入结束。"""
        self._stitcher.is_ending = True
        tail = self._tail
        for offset in range(0, len(tail), FRAME_BYTES):
            await self._send(tail[offset : offset + FRAME_BYTES])
        await self._send(json.dumps({"is_speaking": False}))

    async def next_transcript(self, *, timeout_s: float) -> Transcript | None:
        """在超时时间内等待并返回下一段转写结果。

        Args: timeout_s。
        """
        try:
            async with asyncio.timeout(timeout_s):
                return await self._next()
        except TimeoutError:
            return None

    def transcript(self) -> str:
        """返回当前累计的完整转写文本。"""
        return self._stitcher.text()

    async def aclose(self) -> None:
        """关闭底层语音识别连接。"""
        try:
            await self._connection.close()
        except BaseException:
            self._connection.transport.abort()
            raise

    async def _next(self) -> Transcript:
        """持续接收并解析下一条有效转写结果。"""
        while True:
            try:
                raw = await self._connection.recv()
            except (OSError, WebSocketException) as error:
                raise AsrUnavailable(ASR_DROPPED) from error
            frame = parse_frame(raw)
            if frame is None:
                _logger.debug("speech_asr_frame_ignored", "认不出的回帧")
                continue
            return self._stitcher.absorb(frame)

    async def _send(self, payload: bytes | str) -> None:
        """在超时控制下向识别服务发送数据帧。

        Args: payload。
        """
        try:
            async with asyncio.timeout(SEND_TIMEOUT_S):
                await self._connection.send(payload)
        except (OSError, TimeoutError, WebSocketException) as error:
            raise AsrUnavailable(ASR_DROPPED) from error
