"""点位状态查询的分类、严格运行态读取与超时取消口径。"""

import asyncio
import uuid
from dataclasses import replace
from typing import Never

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from collectwire import FIELD_QUALITY, FIELD_TIMESTAMP_MS, FIELD_VALUE
from lib.errors import DependencyUnavailable
from lib.web import PageParams
from platform_server.apps.collect.crud.point_semantic import (
    MAX_QUERY_TOKENS,
    MIN_SEMANTIC_SIMILARITY,
    _search_bindings,  # pyright: ignore[reportPrivateUsage]  # 理由：单测核验检索绑定阈值
    tokenize_query,
)
from platform_server.apps.collect.errors import HistoryUnavailable
from platform_server.apps.collect.services.point_query import (
    PointFilters,
    PointQueryContext,
    list_points,
    point_status,
)
from platform_server.apps.collect.services.snapshot_source import (
    PointReading,
    decode_reading,
)
from platform_server.apps.collect.services.state_source import (
    UNKNOWN,
    SourceStateSource,
)
from unit.collect_fakes import FakeHistorySource
from unit.publish_fakes import FakeSnapshotSource


@pytest.mark.parametrize("value", [0, False, None, "稳定值"])
def test_old_sample_timestamps_and_falsey_values_are_still_good(
    value: object,
) -> None:
    """验证旧时间戳与假值读数在良好质量下仍判定为 good。

    Args: value。
    """
    reading = PointReading(value=value, timestamp_ms=1, quality="good")
    assert point_status(reading, replace(UNKNOWN, state="online")) == "good"


@pytest.mark.parametrize("literal", ["NaN", "Infinity", "-Infinity"])
def test_a_non_finite_reading_keeps_its_status(literal: str) -> None:
    """验证非有限数值读数仍保留原有质量状态判定。

    Args: literal。
    """
    raw = (
        f'{{"{FIELD_VALUE}": {literal}, "{FIELD_TIMESTAMP_MS}": 1, '
        f'"{FIELD_QUALITY}": "good"}}'
    )
    status = point_status(decode_reading(raw), replace(UNKNOWN, state="online"))
    assert status == "good"


async def test_strict_runtime_read_preserves_dependency_failures() -> None:
    """验证严格模式下运行态读取失败时保留原始依赖异常。"""
    source = SourceStateSource(
        history=FakeHistorySource(failure=HistoryUnavailable("暂时不可用"))
    )
    with pytest.raises(HistoryUnavailable, match="暂时不可用"):
        await source.read([uuid.UUID(int=1)], is_strict=True)


async def test_query_budget_cancels_pending_database_work(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证查询超时时会取消尚未完成的数据库操作。

    Args: monkeypatch。
    """
    canceled = asyncio.Event()
    blocked = asyncio.Event()

    async def execute(*_arguments: object, **_options: object) -> Never:
        """阻塞直至被取消并标记取消事件。

        Args: _arguments, _options。
        """
        try:
            await blocked.wait()
        finally:
            canceled.set()
        raise AssertionError("测试数据库调用不应完成")

    async with AsyncSession() as session:
        monkeypatch.setattr(session, "execute", execute)
        context = PointQueryContext(
            snapshots=FakeSnapshotSource(),
            states=SourceStateSource(history=FakeHistorySource()),
            timeout_s=0,
        )
        with pytest.raises(DependencyUnavailable, match="查询超时"):
            await list_points(
                session,
                context,
                filters=PointFilters(status="abnormal"),
                page=PageParams(page=1, size=20),
            )
    assert canceled.is_set()


def test_point_query_tokenizer_normalizes_and_bounds_tokens() -> None:
    """验证点位查询分词器会归一化空白、去重并限制词数上限。"""
    normalized, compact, tokens = tokenize_query(
        "  空压系统，循环水箱 / 液位 液位 1#机组  "
    )
    assert normalized == "空压系统，循环水箱 / 液位 液位 1#机组"
    assert compact == "空压系统，循环水箱/液位液位1#机组"
    assert tokens == ["空压系统", "循环水箱", "液位", "1#机组"]
    many = " ".join(f"tok{index}" for index in range(15))
    assert len(tokenize_query(many)[2]) == MAX_QUERY_TOKENS


def test_semantic_search_bindings_enforce_similarity_floor() -> None:
    """验证点位语义检索绑定参数携带高于弱相关噪音的相似度下限。"""
    bindings = _search_bindings(
        {
            "query": "综合能耗 2025年10月",
            "source_id": None,
            "limit": 6,
            "signature": "sig",
            "probe": [1.0, 0.0],
        }
    )
    assert bindings["min_similarity"] == MIN_SEMANTIC_SIMILARITY
    assert MIN_SEMANTIC_SIMILARITY >= 0.58
