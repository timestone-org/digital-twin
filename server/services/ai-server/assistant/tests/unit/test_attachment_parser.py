"""附件队列取消、执行超时及损坏进程池的恢复。"""

import asyncio
import base64
from collections.abc import Callable
from concurrent.futures import Future
from concurrent.futures.process import BrokenProcessPool
from unittest.mock import Mock

import pytest

from ai_assistant.apps.chat.services.perception import (
    AsImage,
    attachments,
)
from ai_assistant.apps.chat.services.perception.decoders.text import (
    TextDecoder,
)
from ai_assistant.apps.chat.services.perception.tables import (
    UnsupportedTable,
    parse_table_file,
)
from lib.errors import DependencyUnavailable, ValidationFailed


class ParkedExecutor:
    """已经接收任务但不会给结果的执行器。"""

    def __init__(self, *, is_broken: bool = False) -> None:
        """初始化挂起执行器及其故障模拟标志。

        Args: is_broken。
        """
        self.ready = asyncio.Event()
        self.is_closed = False
        self.is_broken = is_broken

    def submit[**Params, Result](
        self,
        _task: Callable[Params, Result],
        /,
        *_args: Params.args,
        **_kwargs: Params.kwargs,
    ) -> Future[Result]:
        """接收任务并保持挂起或返回损坏异常。

        Args: _task, _args, _kwargs。
        """
        self.ready.set()
        result = Future[Result]()
        if self.is_broken:
            result.set_exception(BrokenProcessPool("worker failed"))
        return result

    def shutdown(self, **options: object) -> None:
        """记录执行器关闭状态并校验关闭参数。

        Args: options。
        """
        assert options == {"wait": False, "cancel_futures": True}
        self.is_closed = True


async def test_format_worker_timeout_discards_the_active_pool(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证解析超时后报告不可用并关闭当前进程池。

    Args: monkeypatch。
    """
    pool = ParkedExecutor()
    monkeypatch.setattr(
        attachments, "ProcessPoolExecutor", Mock(return_value=pool)
    )

    parser = attachments.AttachmentParser(timeout_s=0.01)
    with pytest.raises(DependencyUnavailable, match="超时"):
        await parser.parse("点表.csv", "code,a")
    assert pool.is_closed


def test_attachment_worker_decodes_a_csv() -> None:
    """验证附件解码器可解析合法 CSV 内容。"""
    content = base64.b64encode("code,name\na,出口温度\n".encode()).decode()
    parsed = attachments.decode_attachment("点表.csv", content)
    assert parsed.summary == "2 列 × 1 行"
    assert "出口温度" in parsed.text


@pytest.mark.parametrize(
    ("filename", "content", "hint"),
    [
        ("点表.csv", "%%%", "base64"),
        ("点表.pdf", "JVBERi0xLjQ=", r"\.csv"),
        ("现场.png", "iVBORw0KGgo=", "图片"),
    ],
)
def test_attachment_worker_keeps_validation_messages(
    filename: str, content: str, hint: str
) -> None:
    """验证非法附件类型或编码会抛出含预期提示的校验错误。

    Args: filename, content, hint。
    """
    with pytest.raises(ValidationFailed, match=hint):
        attachments.decode_attachment(filename, content)


async def test_canceling_queued_parse_keeps_the_worker_running(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证取消排队任务不关闭进程池，取消运行任务则关闭进程池。

    Args: monkeypatch。
    """
    pool = ParkedExecutor()
    monkeypatch.setattr(
        attachments, "ProcessPoolExecutor", Mock(return_value=pool)
    )

    parser = attachments.AttachmentParser()
    first = asyncio.create_task(parser.parse("点表.csv", "code,a"))
    await pool.ready.wait()
    waiting = asyncio.create_task(parser.parse("巡检.csv", "code,b"))
    await asyncio.sleep(0)
    waiting.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiting
    assert not pool.is_closed

    first.cancel()
    with pytest.raises(asyncio.CancelledError):
        await first
    assert pool.is_closed


async def test_broken_worker_pool_reports_unavailable_and_releases_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证进程池损坏时报告依赖不可用并释放该进程池。

    Args: monkeypatch。
    """
    pool = ParkedExecutor(is_broken=True)
    monkeypatch.setattr(
        attachments, "ProcessPoolExecutor", Mock(return_value=pool)
    )

    parser = attachments.AttachmentParser()
    with pytest.raises(DependencyUnavailable, match="暂时不可用"):
        await parser.parse("点表.csv", "code,a")
    assert pool.is_closed


@pytest.mark.parametrize(
    ("filename", "hint"),
    [
        ("点表.pdf", r"\.csv"),
        ("现场.png", "图片"),
    ],
    ids=["unsupported-suffix", "image-suffix"],
)
async def test_rejected_suffixes_fail_before_spawning_pool(
    monkeypatch: pytest.MonkeyPatch, filename: str, hint: str
) -> None:
    """验证不支持与图片后缀在创建进程池前直接拒绝。

    Args: monkeypatch, filename, hint。
    """
    factory = Mock(side_effect=AssertionError("must not spawn worker pool"))
    monkeypatch.setattr(attachments, "ProcessPoolExecutor", factory)
    parser = attachments.AttachmentParser()
    with pytest.raises(ValidationFailed, match=hint):
        await parser.parse(filename, "not-even-decoded")
    factory.assert_not_called()


def test_text_decoder_decodes_plain_text_directly() -> None:
    """验证纯文本解码器直接解码文本字节并生成行数摘要。"""
    decoded = TextDecoder().decode("第一行\n第二行".encode(), "note.txt")
    assert decoded == attachments.AsText(
        text="第一行\n第二行", is_truncated=False, summary="2 行"
    )


def test_parse_table_file_rejects_non_table_suffix() -> None:
    """验证表格专用解析入口拒绝非表格后缀文件。"""
    with pytest.raises(UnsupportedTable, match=r"\.csv"):
        parse_table_file("说明.txt", b"hello")


def test_decode_attachment_rejects_non_text_decoder_output(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证解码器返回非文本对象时仍抛出图片端点校验错误。

    Args: monkeypatch。
    """

    class _ImageStub:
        """返回图片结果的测试解码器替身。"""

        def decode(self, _raw: bytes, _filename: str) -> AsImage:
            """返回固定图片对象。Args: _raw, _filename。"""
            return AsImage(
                data_uri="data:image/png;base64,AA==", media_type="image/png"
            )

    monkeypatch.setattr(
        attachments, "_require_text_decoder", lambda _name: _ImageStub()
    )
    content = base64.b64encode(b"data").decode()
    with pytest.raises(ValidationFailed, match="图片"):
        attachments.decode_attachment("点表.csv", content)
