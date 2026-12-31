"""提供附件内容的解码与超时隔离解析能力。"""

import asyncio
import base64
import binascii
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from contextlib import suppress
from multiprocessing import get_context
from multiprocessing.process import BaseProcess
from typing import cast

from ai_assistant.apps.chat.services.perception import (
    AsText,
    InputDecoder,
    UnsupportedInput,
    decoder_for,
)
from ai_assistant.apps.chat.services.perception.decoders.image import (
    ImageDecoder,
)
from lib.errors import DependencyUnavailable, ValidationFailed

_PARSE_TIMEOUT_S = 15.0  # 附件解析超时秒数


class AttachmentParser:
    """提供带超时与并发限制的附件解析器。"""

    def __init__(self, *, timeout_s: float = _PARSE_TIMEOUT_S) -> None:
        """初始化附件解析器及单次解析超时配置。

        Args: timeout_s。
        """
        self._timeout_s = timeout_s
        self._slot = asyncio.Lock()
        self._executor: ProcessPoolExecutor | None = None

    async def parse(self, filename: str, content_base64: str) -> AsText:
        """解析 Base64 编码的附件并返回文本结果。

        Args: filename, content_base64。
        """
        _require_text_decoder(filename)
        try:
            async with asyncio.timeout(self._timeout_s):
                async with self._slot:
                    return await self._run(filename, content_base64)
        except TimeoutError as error:
            raise DependencyUnavailable(
                "附件解析超时，请缩小文件后重试"
            ) from error

    async def close(self) -> None:
        """关闭解析器并释放其占用的运行资源。"""
        self._discard()

    async def _run(self, filename: str, content_base64: str) -> AsText:
        """执行单次附件解码任务并返回文本结果。

        Args: filename, content_base64。
        """
        if self._executor is None:
            self._executor = ProcessPoolExecutor(
                max_workers=1, mp_context=get_context("spawn")
            )
        try:
            return await asyncio.get_running_loop().run_in_executor(
                self._executor, decode_attachment, filename, content_base64
            )
        except asyncio.CancelledError:
            self._discard()
            raise
        except BrokenProcessPool as error:
            self._discard()
            raise DependencyUnavailable("附件解析暂时不可用") from error

    def _discard(self) -> None:
        """销毁当前执行资源并中止未完成任务。"""
        executor, self._executor = self._executor, None
        if executor is None:
            return
        processes = cast(
            "dict[int, BaseProcess] | None",
            getattr(executor, "_processes", None),
        )
        for process in tuple((processes or {}).values()):
            with suppress(ProcessLookupError):
                process.kill()
        executor.shutdown(wait=False, cancel_futures=True)


def _require_text_decoder(filename: str) -> InputDecoder:
    """按文件名预检并选取非图片附件解码器。

    Args: filename。
    """
    try:
        decoder = decoder_for(filename)
    except UnsupportedInput as error:
        raise ValidationFailed(str(error)) from error
    if isinstance(decoder, ImageDecoder):
        raise ValidationFailed("图片不走这条端点，随消息一起发就行")
    return decoder


def decode_attachment(filename: str, content_base64: str) -> AsText:
    """解码 Base64 附件内容为文本结果并校验输入格式。

    Args: filename, content_base64。
    """
    decoder = _require_text_decoder(filename)
    try:
        content = base64.b64decode(content_base64, validate=True)
    except (binascii.Error, ValueError) as error:
        raise ValidationFailed("文件内容不是合法的 base64") from error
    try:
        decoded = decoder.decode(content, filename)
    except UnsupportedInput as error:
        raise ValidationFailed(str(error)) from error
    if not isinstance(decoded, AsText):
        raise ValidationFailed("图片不走这条端点，随消息一起发就行")
    return decoded
