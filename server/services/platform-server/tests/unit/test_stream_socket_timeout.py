"""抽取队列套接字超时覆盖全部消费循环阻塞读的契约测试。"""

import pytest

from lib.stream import RedisStream
from platform_server.apps.assets.services.compress_worker import (
    COMPRESS_BLOCK_MS,
)
from platform_server.container import STREAM_READ_MARGIN_S, _build_stream
from unit.wiring_fakes import build_settings

# 参与最大阻塞时长计算的消费旋钮名
BLOCK_KNOBS = (
    "acstartup_block_ms",
    "acmodel_block_ms",
    "modeling_block_ms",
    "acdaily_block_ms",
)


def _socket_timeout_of(stream: RedisStream) -> float:
    """取装配出的套接字超时。Args: stream。"""
    kwargs = stream._client.connection_pool.connection_kwargs
    timeout = kwargs["socket_timeout"]
    assert isinstance(timeout, float)
    return timeout


@pytest.mark.parametrize("knob", BLOCK_KNOBS)
def test_timeout_covers_the_longest_block(knob: str) -> None:
    """验证套接字超时覆盖各可配消费旋钮的最大阻塞时长。

    Args: knob。
    """
    settings = build_settings().model_copy(update={knob: 20_000})
    timeout = _socket_timeout_of(_build_stream(settings))
    assert timeout == pytest.approx(20.0 + STREAM_READ_MARGIN_S)


def test_timeout_covers_the_compress_loop_too() -> None:
    """验证套接字超时同样覆盖固定阻塞时长的压缩循环。"""
    shortened = dict.fromkeys(BLOCK_KNOBS, 1_000)
    settings = build_settings().model_copy(update=shortened)
    timeout = _socket_timeout_of(_build_stream(settings))
    assert timeout >= COMPRESS_BLOCK_MS / 1000 + STREAM_READ_MARGIN_S
