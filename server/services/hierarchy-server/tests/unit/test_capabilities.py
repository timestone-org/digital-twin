"""验证能力端点返回的上限与服务校验常量保持一致。"""

from uuid import uuid4

import pytest

from hierarchy_server.apps.projects.api import projects as api
from hierarchy_server.apps.projects.schemas.graph import MAX_EDGES, MAX_NODES
from hierarchy_server.apps.projects.schemas.projects import HISTORY_LIMIT
from lib.auth.context import CallerContext


def _caller() -> CallerContext:
    """构造具备查看权限的测试调用方身份。"""
    return CallerContext(
        user_id=uuid4(),
        username="viewer",
        role="viewer",
        permissions=frozenset({"hierarchy:view"}),
    )


async def test_capabilities_report_the_enforced_limits() -> None:
    """验证能力端点返回当前生效的节点、边与历史上限。"""
    reported = (await api.capabilities(_caller())).data

    assert reported is not None
    assert (
        reported.max_nodes,
        reported.max_edges,
        reported.history_limit,
    ) == (MAX_NODES, MAX_EDGES, HISTORY_LIMIT)


async def test_capabilities_follow_the_constants(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证能力端点随上限常量动态更新返回值。

    Args: monkeypatch。
    """
    monkeypatch.setattr(api, "MAX_NODES", 7)
    monkeypatch.setattr(api, "MAX_EDGES", 8)
    monkeypatch.setattr(api, "HISTORY_LIMIT", 9)

    reported = (await api.capabilities(_caller())).data

    assert reported is not None
    assert (
        reported.max_nodes,
        reported.max_edges,
        reported.history_limit,
    ) == (7, 8, 9)
