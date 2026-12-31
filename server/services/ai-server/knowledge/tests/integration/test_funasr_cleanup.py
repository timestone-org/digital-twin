"""语音上游关闭被取消时仍须释放 TCP 连接。"""

import asyncio

import pytest
from unit.funasr_fakes import BINARY, FakeFunAsr
from websockets.asyncio.client import ClientConnection, connect

from knowledge_server.apps.speech.errors import AsrUnavailable
from knowledge_server.apps.speech.services import funasr
from knowledge_server.apps.speech.services.funasr import FunAsrLeg


async def test_cancelled_close_aborts_the_upstream_transport(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证关闭被取消时仍会中止上游传输连接。Args: monkeypatch。"""
    entered_close = asyncio.Event()

    async def blocked_close() -> None:
        """模拟阻塞的关闭调用。"""
        entered_close.set()
        await asyncio.Future[None]()

    async with (
        FakeFunAsr().serving() as url,
        connect(url, subprotocols=[BINARY]) as connection,
    ):
        leg = FunAsrLeg(connection)
        with monkeypatch.context() as patch:
            patch.setattr(connection, "close", blocked_close)
            closing = asyncio.create_task(leg.aclose())
            await entered_close.wait()
            closing.cancel()
            with pytest.raises(asyncio.CancelledError):
                await closing
            is_closing = connection.transport.is_closing()
    assert is_closing, "取消关闭操作后，上游 TCP 仍然处于打开状态"


@pytest.mark.parametrize("is_cancelled", [False, True])
async def test_failed_init_releases_the_connected_transport(
    monkeypatch: pytest.MonkeyPatch, is_cancelled: bool
) -> None:
    """验证初始化发送失败时仍会释放已建立的上游连接。

    Args: monkeypatch, is_cancelled。
    """
    failure = (
        asyncio.CancelledError()
        if is_cancelled
        else AsrUnavailable("init failed")
    )

    async def failed_send(_leg: FunAsrLeg, _text: str) -> None:
        """模拟初始化发送失败。Args: _leg, _text。"""
        raise failure

    async with (
        FakeFunAsr().serving() as url,
        connect(url, subprotocols=[BINARY]) as connection,
    ):

        async def connected(
            *_args: object, **_kwargs: object
        ) -> ClientConnection:
            """返回预建的测试连接。Args: _args, _kwargs。"""
            return connection

        with monkeypatch.context() as patch:
            patch.setattr(funasr, "funasr_connection", connected)
            patch.setattr(FunAsrLeg, "send_text", failed_send)
            with pytest.raises(type(failure)):
                await funasr.open_leg(
                    funasr.FunAsrConfig(url=url), wav_name="init"
                )
            is_closing = connection.transport.is_closing()
    assert is_closing, "初始化失败后，上游 TCP 仍然处于打开状态"


async def test_failed_init_preserves_the_send_error_when_close_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证初始化与关闭均失败时保留原始异常并释放连接。Args: monkeypatch。"""
    send_error = AsrUnavailable("init failed")

    async def failed_send(_leg: FunAsrLeg, _text: str) -> None:
        """模拟初始化发送异常。Args: _leg, _text。"""
        raise send_error

    async def failed_close() -> None:
        """模拟关闭连接异常。"""
        raise OSError("close failed")

    async with (
        FakeFunAsr().serving() as url,
        connect(url, subprotocols=[BINARY]) as connection,
    ):

        async def connected(
            *_args: object, **_kwargs: object
        ) -> ClientConnection:
            """返回预建的测试连接。Args: _args, _kwargs。"""
            return connection

        with monkeypatch.context() as patch:
            patch.setattr(funasr, "funasr_connection", connected)
            patch.setattr(FunAsrLeg, "send_text", failed_send)
            patch.setattr(connection, "close", failed_close)
            with pytest.raises(AsrUnavailable) as caught:
                await funasr.open_leg(
                    funasr.FunAsrConfig(url=url), wav_name="init"
                )
            assert caught.value is send_error
            assert connection.transport.is_closing()
