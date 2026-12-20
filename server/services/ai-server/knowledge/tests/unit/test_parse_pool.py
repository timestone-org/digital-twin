"""验证解析执行池在任务超时与回收后可继续服务后续解析请求。"""

import time

import pytest

from knowledge_server.apps.knowledge.services.embedding import NullEmbedder
from knowledge_server.apps.knowledge.services.indexing import build_indexes
from knowledge_server.apps.knowledge.services.ingest_pipeline import (
    IngestDeps,
    IngestFailed,
    _parsed_locally,
)
from knowledge_server.apps.knowledge.services.parse_pool import RecyclingPool
from knowledge_server.apps.knowledge.services.parsing import RawItem

_STUCK_S = 60.0  # 阻塞任务的持续时长


def _deps(pool: RecyclingPool, timeout_s: float) -> IngestDeps:
    """构造测试用摄取依赖。Args: pool, timeout_s。"""
    return IngestDeps(
        sources=(),
        embedder=NullEmbedder(),
        indexes=build_indexes(4),
        pool=pool,
        store=None,
        parse_timeout_s=timeout_s,
    )


def _markdown() -> RawItem:
    """构造测试用 Markdown 原件。"""
    return RawItem(
        filename="手册.md",
        media_type="text/markdown",
        content="# 冷却水\n出口温度不得高于 65 ℃".encode(),
    )


async def test_a_timed_out_parse_does_not_starve_the_next_one() -> None:
    """验证单次解析超时不会阻塞后续正常解析任务。"""
    pool = RecyclingPool()
    try:
        pool.submit(time.sleep, _STUCK_S)
        with pytest.raises(IngestFailed, match="解析超时"):
            await _parsed_locally(_deps(pool, 0.5), _markdown())

        made = await _parsed_locally(_deps(pool, 30.0), _markdown())

        assert made.blocks
    finally:
        pool.close()


def test_recycling_kills_the_process_that_was_stuck() -> None:
    """验证执行池回收后可立即执行新任务。"""
    pool = RecyclingPool()
    try:
        stuck = pool.submit(time.sleep, _STUCK_S)
        started = time.monotonic()
        while not stuck.running() and time.monotonic() - started < 30:
            time.sleep(0.05)

        pool.recycle()

        assert pool.submit(abs, -1).result(timeout=30) == 1
    finally:
        pool.close()
