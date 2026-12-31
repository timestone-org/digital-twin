"""BDM 目录的字段映射、精确过滤和无密钥出参。"""

from collections.abc import Callable

import httpx
import pytest
from pydantic import ValidationError

from lib.errors import ValidationFailed
from platform_server.apps.modeling.schemas.bdm import BdmCatalogQuery
from platform_server.apps.modeling.services import bdm_catalog
from platform_server.apps.modeling.services.bdm_client import (
    BdmClient,
    BdmConnection,
    BdmReadFailed,
)
from unit.test_modeling_bdm import SECRET, connection, success


def replace_transport(
    monkeypatch: pytest.MonkeyPatch,
    respond: Callable[[httpx.Request], httpx.Response],
) -> None:
    """替换目录服务的模拟 HTTP 传输。Args: monkeypatch, respond。"""

    def client(_connection: BdmConnection) -> BdmClient:
        """创建使用模拟传输的 BDM 客户端。Args: _connection。"""
        return BdmClient(connection(), transport=httpx.MockTransport(respond))

    monkeypatch.setattr(bdm_catalog, "BdmClient", client)


async def test_point_catalog_filters_and_missing_system_are_preserved(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证点位目录过滤参数与缺失系统字段映射。Args: monkeypatch。"""

    def respond(request: httpx.Request) -> httpx.Response:
        """校验过滤参数并返回单条点位目录。Args: request。"""
        assert request.url.path == "/api/bdm/training-data/points"
        assert request.url.params["keyword"] == "温度"
        assert request.url.params["code"] == "P_1"
        assert request.url.params["system"] == "空压"
        return success(
            {
                "total": 1,
                "page": 1,
                "pageSize": 50,
                "systemFilterAvailable": True,
                "items": [
                    {
                        "pointId": "p1",
                        "code": "P_1",
                        "name": "温度",
                        "historyAvailable": True,
                    }
                ],
            }
        )

    replace_transport(monkeypatch, respond)
    result = await bdm_catalog.read_catalog(
        connection(), BdmCatalogQuery(keyword="温度", code="P_1", system="空压")
    )
    assert result.system_filter_available is True
    assert result.items[0].model_dump() == {
        "identifier": "p1",
        "code": "P_1",
        "name": "温度",
        "system": None,
        "history_available": True,
        "table_type": None,
        "unit": None,
    }
    assert SECRET not in result.model_dump_json()


@pytest.mark.parametrize("kind", ["point", "raw", "formula"])
async def test_names_are_filtered_upstream_for_every_catalog(
    monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    """验证各类目录均向上游透传名称过滤条件。Args: monkeypatch, kind。"""

    def respond(request: httpx.Request) -> httpx.Response:
        """校验名称和分页参数并返回空目录。Args: request。"""
        assert request.url.params["name"] == "温度"
        assert request.url.params["page"] == "3"
        assert "keyword" not in request.url.params
        return success({"total": 0, "page": 3, "pageSize": 50, "items": []})

    replace_transport(monkeypatch, respond)
    query = BdmCatalogQuery.model_validate(
        {"kind": kind, "name": "温度", "page": 3}
    )
    result = await bdm_catalog.read_catalog(connection(), query)
    assert result.total == 0
    assert result.page == 3


def test_name_filter_has_upstream_character_limit() -> None:
    """验证目录名称过滤遵守字符长度上限。"""
    with pytest.raises(ValidationError):
        BdmCatalogQuery.model_validate({"name": "温" * 101})


async def test_empty_catalog_accepts_omitted_zero_total(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证空目录响应省略总数时按零处理。Args: monkeypatch。"""

    def respond(_request: httpx.Request) -> httpx.Response:
        """返回不含总数的空目录响应。Args: _request。"""
        return success({"page": 1, "pageSize": 50, "items": []})

    replace_transport(monkeypatch, respond)
    result = await bdm_catalog.read_catalog(connection(), BdmCatalogQuery())
    assert result.total == 0
    assert result.items == []


async def test_populated_catalog_requires_total(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证非空目录缺失总数时报错。Args: monkeypatch。"""

    def respond(_request: httpx.Request) -> httpx.Response:
        """返回缺少总数的非空目录响应。Args: _request。"""
        return success(
            {"page": 1, "pageSize": 50, "items": [{"pointId": "p1"}]}
        )

    replace_transport(monkeypatch, respond)
    with pytest.raises(BdmReadFailed, match="响应格式"):
        await bdm_catalog.read_catalog(connection(), BdmCatalogQuery())


@pytest.mark.parametrize("is_available", [True, False])
async def test_point_systems_preserve_upstream_capability(
    monkeypatch: pytest.MonkeyPatch, is_available: bool
) -> None:
    """验证系统列表保留上游筛选可用性标记。Args: monkeypatch, is_available。"""

    def respond(request: httpx.Request) -> httpx.Response:
        """返回系统列表与筛选能力标记。Args: request。"""
        assert request.url.path == "/api/bdm/training-data/points/systems"
        return success(
            {
                "items": ["空压系统", "空调系统"] if is_available else [],
                "systemFilterAvailable": is_available,
            }
        )

    replace_transport(monkeypatch, respond)
    result = await bdm_catalog.read_systems(connection())
    assert result.system_filter_available is is_available
    assert result.items == (["空压系统", "空调系统"] if is_available else [])
    assert SECRET not in result.model_dump_json()


async def test_disabled_systems_are_unavailable() -> None:
    """验证未启用集成时读取系统列表报错。"""
    with pytest.raises(BdmReadFailed, match="未启用"):
        await bdm_catalog.read_systems(None)


@pytest.mark.parametrize(
    "data",
    [{"items": []}, {"items": [12], "systemFilterAvailable": True}],
)
async def test_malformed_systems_are_rejected(
    monkeypatch: pytest.MonkeyPatch, data: dict[str, object]
) -> None:
    """验证畸形系统列表响应会被拒绝。Args: monkeypatch, data。"""
    replace_transport(monkeypatch, lambda _request: success(data))
    with pytest.raises(BdmReadFailed, match="响应格式"):
        await bdm_catalog.read_systems(connection())


async def test_point_configuration_audit_is_explicit_and_preserves_metadata(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证包含不可查点位参数透传及元数据保留。Args: monkeypatch。"""

    def respond(request: httpx.Request) -> httpx.Response:
        """校验不可查标记并返回点位元数据。Args: request。"""
        assert request.url.params["includeUnqueryable"] == "true"
        return success(
            {
                "total": 1,
                "page": 1,
                "pageSize": 50,
                "items": [
                    {
                        "pointId": "p1",
                        "tableType": "Run",
                        "historyAvailable": False,
                    }
                ],
            }
        )

    replace_transport(monkeypatch, respond)
    result = await bdm_catalog.read_catalog(
        connection(), BdmCatalogQuery(include_unqueryable=True)
    )
    assert result.items[0].history_available is False
    assert result.items[0].table_type == "Run"


async def test_raw_name_and_system_filter_preserves_unit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证原始属性目录按名称与系统过滤并保留单位。Args: monkeypatch。"""

    def respond(request: httpx.Request) -> httpx.Response:
        """校验原始属性过滤参数并返回含单位条目。Args: request。"""
        assert dict(request.url.params) == {
            "kind": "raw",
            "name": "功率",
            "system": "空压系统",
            "page": "1",
            "pageSize": "50",
        }
        return success(
            {
                "total": 1,
                "page": 1,
                "pageSize": 50,
                "items": [
                    {
                        "propertyId": "r1",
                        "nodeName": "1#空压机",
                        "propertyName": "功率",
                        "unit": "kW",
                    }
                ],
            }
        )

    replace_transport(monkeypatch, respond)
    result = await bdm_catalog.read_catalog(
        connection(),
        BdmCatalogQuery(kind="raw", name="功率", system="空压系统"),
    )
    assert result.items[0].unit == "kW"
    assert result.items[0].name == "1#空压机 · 功率"


@pytest.mark.parametrize(
    ("kind", "item", "expected"),
    [
        (
            "raw",
            {
                "propertyId": "r1",
                "nodeName": "空压机",
                "propertyName": "功率",
                "nodeSystem": "空压",
            },
            "空压机 · 功率",
        ),
        ("formula", {"code": "F_1", "name": "日用水"}, "日用水"),
    ],
)
async def test_property_and_formula_directories(
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    item: dict[str, object],
    expected: str,
) -> None:
    """验证属性与公式目录条目名称映射。

    Args: monkeypatch, kind, item, expected。
    """

    def respond(request: httpx.Request) -> httpx.Response:
        """校验目录类型并返回单个测试条目。Args: request。"""
        assert request.url.params["kind"] == kind
        return success({"total": 1, "page": 2, "pageSize": 50, "items": [item]})

    replace_transport(monkeypatch, respond)
    query = BdmCatalogQuery.model_validate({"kind": kind, "page": 2})
    result = await bdm_catalog.read_catalog(connection(), query)
    assert result.items[0].name == expected
    assert result.page == 2


@pytest.mark.parametrize(
    "values",
    [
        {"kind": "formula", "keyword": "x"},
        {"kind": "raw", "code": "x"},
        {"kind": "formula", "system": "x"},
        {"kind": "raw", "include_unqueryable": True},
        {"kind": "formula", "include_unqueryable": True},
    ],
)
async def test_unsupported_filters_are_not_silently_ignored(
    values: dict[str, object],
) -> None:
    """验证目录类型不支持的过滤条件会报错。Args: values。"""
    with pytest.raises(ValidationFailed):
        await bdm_catalog.read_catalog(
            connection(), BdmCatalogQuery.model_validate(values)
        )


async def test_disabled_catalog_is_unavailable() -> None:
    """验证未启用集成时读取目录报错。"""
    with pytest.raises(BdmReadFailed, match="未启用"):
        await bdm_catalog.read_catalog(None, BdmCatalogQuery())


async def test_unavailable_system_filter_is_rejected(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证上游不支持系统过滤时返回校验错误。Args: monkeypatch。"""

    def respond(_request: httpx.Request) -> httpx.Response:
        """返回系统过滤不可用的目录响应。Args: _request。"""
        return success(
            {
                "total": 0,
                "page": 1,
                "pageSize": 50,
                "systemFilterAvailable": False,
                "items": [],
            }
        )

    replace_transport(monkeypatch, respond)
    with pytest.raises(ValidationFailed, match="系统过滤"):
        await bdm_catalog.read_catalog(
            connection(), BdmCatalogQuery(system="空压")
        )


@pytest.mark.parametrize(
    "item",
    [
        {"code": "P_1"},
        {"pointId": 12},
        {"pointId": "p1", "historyAvailable": "yes"},
    ],
)
async def test_malformed_catalog_is_not_an_empty_list(
    monkeypatch: pytest.MonkeyPatch, item: dict[str, object]
) -> None:
    """验证畸形目录条目会报错而不被视为正常空列表。Args: monkeypatch, item。"""

    def respond(_request: httpx.Request) -> httpx.Response:
        """返回含预设畸形条目的目录响应。Args: _request。"""
        return success({"total": 1, "page": 1, "pageSize": 50, "items": [item]})

    replace_transport(monkeypatch, respond)
    with pytest.raises(BdmReadFailed):
        await bdm_catalog.read_catalog(connection(), BdmCatalogQuery())
