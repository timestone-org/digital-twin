"""验证跨模块只读工具的字段收窄、截断提示与参数校验契约。"""

from collections.abc import Callable

import httpx
import pytest

from ai_assistant.apps.chat.services.tools.providers.server import (
    ServerTools,
    UnknownServerTool,
)
from ai_assistant.upstream import PlatformClient

Handler = Callable[[httpx.Request], httpx.Response]

HEADERS = {"X-Auth-User-Id": "u1", "X-Auth-Sig": "s1"}  # 测试用鉴权请求头


def _pages(batches: list[list[object]]) -> Handler:
    """构造按顺序返回分页结果的模拟处理器。

    Args: batches。
    """
    served = iter(batches)

    def handler(_request: httpx.Request) -> httpx.Response:
        """返回下一批模拟分页数据，耗尽后返回空页。

        Args: _request。
        """
        items = next(served, [])
        return httpx.Response(
            200,
            json={
                "code": 0,
                "message": "ok",
                "trace_id": "t",
                "data": {
                    "items": items,
                    "page": 1,
                    "size": 200,
                    "total": len(items),
                },
            },
        )

    return handler


def _tools(handler: Handler) -> ServerTools:
    """构造绑定模拟传输层的服务端工具调用器。

    Args: handler。
    """
    client = PlatformClient(base_url="http://platform.test", timeout_s=5)
    client.use_transport(httpx.MockTransport(handler))
    return ServerTools(platform=client, headers=dict(HEADERS))


SOURCE_ID = "0198c0de-0000-7000-8000-0000000000aa"  # 测试用数据源标识


def _listing(rows: list[object]) -> Handler:
    """构造直接返回数组载荷的模拟处理器。

    Args: rows。
    """

    def handler(_request: httpx.Request) -> httpx.Response:
        """返回携带列表数据的模拟成功响应。

        Args: _request。
        """
        return httpx.Response(
            200,
            json={"code": 0, "message": "ok", "trace_id": "t", "data": rows},
        )

    return handler


async def test_listing_dashboards_narrows_and_passes_the_filters() -> None:
    """验证大屏列表工具会透传过滤条件并收窄返回字段。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """断言大屏列表请求参数并返回模拟分页结果。

        Args: request。
        """
        assert request.url.path.endswith("/dashboards")
        assert request.url.params["q"] == "光伏"
        assert request.url.params["project_id"] == "p1"
        return _pages(
            [
                [
                    {
                        "id": "d1",
                        "name": "光伏总览",
                        "project_id": "p1",
                        "updated_at": "2026-08-25T00:00:00Z",
                        "node_count": 12,
                        "is_public": True,
                    }
                ]
            ]
        )(request)

    got = await _tools(handler)(
        "dashboards.list", {"keyword": "光伏", "project_id": "p1"}
    )
    assert isinstance(got, dict)
    assert got["dashboards"] == [
        {
            "id": "d1",
            "name": "光伏总览",
            "project_id": "p1",
            "updated_at": "2026-08-25T00:00:00Z",
        }
    ]
    assert "已全部列出" in str(got["note"])


async def test_a_long_dashboard_list_is_clipped_and_says_so() -> None:
    """验证大屏列表超过上限时会被截断并在说明中显式提示。"""
    rows: list[object] = [
        {"id": f"d{i}", "name": f"屏{i}", "project_id": "p1"} for i in range(25)
    ]
    got = await _tools(_pages([rows]))("dashboards.list", {})
    assert isinstance(got, dict)
    assert len(got["dashboards"]) == 20
    assert "共 25 条" in str(got["note"])
    assert "前 20 条" in str(got["note"])


async def test_listing_tables_narrows_to_the_card_fields() -> None:
    """验证台账表列表工具会透传关键词并仅保留摘要字段。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """断言台账表查询参数并返回模拟表列表。

        Args: request。
        """
        assert request.url.path.endswith("/dataset-tables")
        assert request.url.params["q"] == "光伏"
        row = {
            "id": "t1",
            "code": "pv_day",
            "name": "光伏日报",
            "collect_mode": "aggregate",
            "collect_interval_ms": 10000,
            "retention_days": 30,
            "column_count": 8,
        }
        return _pages([[row]])(request)

    got = await _tools(handler)("datasets.list_tables", {"keyword": "光伏"})
    assert isinstance(got, dict)
    assert got["tables"] == [
        {
            "id": "t1",
            "code": "pv_day",
            "name": "光伏日报",
            "collect_mode": "aggregate",
            "collect_interval_ms": 10000,
        }
    ]


async def test_reading_saved_columns_keeps_the_formula() -> None:
    """验证读取台账列定义时保留公式字段并剔除冗余元数据。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """断言列查询路径并返回模拟列清单。

        Args: request。
        """
        assert request.url.path.endswith(
            "/dataset-tables/0190a000-0000-7000-8000-000000000001/columns"
        )
        return _listing(
            [
                {
                    "id": "c1",
                    "table_id": "0190a000-0000-7000-8000-000000000001",
                    "key": "本期",
                    "name": "本期值",
                    "unit": "kWh",
                    "data_type": "number",
                    "source": "opcua",
                    "node_key": f"{SOURCE_ID}:K1",
                    "formula": None,
                    "agg": "avg",
                },
                {
                    "id": "c2",
                    "table_id": "0190a000-0000-7000-8000-000000000001",
                    "key": "增量",
                    "name": "增量",
                    "unit": None,
                    "data_type": "number",
                    "source": "formula",
                    "node_key": None,
                    "formula": "{本期} - PREV({本期}, 1)",
                },
            ]
        )(request)

    got = await _tools(handler)(
        "datasets.read_columns",
        {"table_id": "0190a000-0000-7000-8000-000000000001"},
    )
    assert isinstance(got, dict)
    columns = got["columns"]
    assert isinstance(columns, list)
    assert "id" not in columns[0]
    assert columns[0]["node_key"] == f"{SOURCE_ID}:K1"
    assert columns[1]["source"] == "formula"
    assert columns[1]["formula"] == "{本期} - PREV({本期}, 1)"


async def test_reading_saved_columns_without_a_table_id_is_refused() -> None:
    """验证读取台账列定义缺少表标识时会被拒绝。"""
    with pytest.raises(UnknownServerTool):
        await _tools(_listing([]))("datasets.read_columns", {})


async def test_searching_assets_narrows_and_passes_the_filters() -> None:
    """验证素材搜索会透传过滤条件与截断探测上限并收窄返回字段。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """断言素材搜索参数并返回模拟素材列表。

        Args: request。
        """
        assert request.url.path.endswith("/assets")
        assert request.url.params["q"] == "泵"
        assert request.url.params["kind"] == "model"
        assert request.url.params["limit"] == "21"
        return _listing(
            [
                {
                    "id": "a1",
                    "ref": "asset:a1",
                    "name": "水泵",
                    "kind": "model",
                    "size_bytes": 1024,
                    "variants": [
                        {
                            "variant": "light",
                            "label": "轻量",
                            "status": "ready",
                            "size_bytes": 128,
                        }
                    ],
                }
            ]
        )(request)

    got = await _tools(handler)(
        "assets.search", {"keyword": "泵", "kind": "model"}
    )
    assert isinstance(got, dict)
    assert got["assets"] == [
        {
            "id": "a1",
            "ref": "asset:a1",
            "name": "水泵",
            "kind": "model",
            "variants": [{"variant": "light", "status": "ready"}],
        }
    ]


async def test_a_full_asset_window_is_reported_as_clipped() -> None:
    """验证素材结果达到探测上限时会在说明中提示尚有更多记录。"""
    rows: list[object] = [
        {"id": f"a{i}", "name": f"素材{i}", "kind": "image", "variants": []}
        for i in range(21)
    ]
    got = await _tools(_listing(rows))("assets.search", {})
    assert isinstance(got, dict)
    assert len(got["assets"]) == 20
    assert "还有更多" in str(got["note"])


async def test_an_empty_asset_search_says_there_is_none() -> None:
    """验证素材搜索无结果时明确说明不存在匹配素材。"""
    got = await _tools(_listing([]))("assets.search", {"keyword": "毫不相干"})
    assert isinstance(got, dict)
    assert got["assets"] == []
    assert "真的没有" in str(got["note"])


def _point_row(code: str) -> dict[str, object]:
    """构造单条点位详情样本。

    Args: code。
    """
    return {
        "id": "p1",
        "source_id": SOURCE_ID,
        "node_key": f"{SOURCE_ID}:{code}",
        "code": code,
        "name": "出口温度",
        "address": "ns=2;s=K1.T",
        "data_type": "float",
        "unit": "℃",
        "sampling_interval_ms": 1000,
        "deadband": 0.5,
        "archive_enabled": True,
        "archive_max_interval_ms": 60000,
        "archive_retention_days": None,
        "created_at": "2026-08-25T00:00:00Z",
        "updated_at": "2026-08-25T00:00:00Z",
    }


async def test_point_detail_matches_the_code_exactly() -> None:
    """验证点位详情工具按编码精确匹配并排除模糊命中的其他点位。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """断言点位查询参数并返回含相似编码的分页结果。

        Args: request。
        """
        assert request.url.params["source_id"] == SOURCE_ID
        assert request.url.params["q"] == "K1_T"
        return _pages([[_point_row("K1_T10"), _point_row("K1_T")]])(request)

    got = await _tools(handler)(
        "points.detail", {"node_key": f"{SOURCE_ID}:K1_T"}
    )
    assert isinstance(got, dict)
    assert got["point"] == {
        "node_key": f"{SOURCE_ID}:K1_T",
        "source_id": SOURCE_ID,
        "code": "K1_T",
        "name": "出口温度",
        "unit": "℃",
        "data_type": "float",
        "address": "ns=2;s=K1.T",
        "sampling_interval_ms": 1000,
        "deadband": 0.5,
        "archive_enabled": True,
        "archive_max_interval_ms": 60000,
        "archive_retention_days": None,
    }


async def test_a_missing_point_is_answered_not_invented() -> None:
    """验证查询不存在的点位时返回空结果与明确提示。"""
    got = await _tools(_pages([[]]))(
        "points.detail", {"node_key": f"{SOURCE_ID}:NOPE"}
    )
    assert isinstance(got, dict)
    assert got["point"] is None
    assert "没有这个点位" in str(got["note"])


async def test_a_malformed_node_key_is_refused_before_the_call() -> None:
    """验证格式非法的点位键在请求上游前即被拒绝。"""
    for node_key in ("no-colon", "not-a-uuid:K1", f"{SOURCE_ID}:"):
        with pytest.raises(UnknownServerTool):
            await _tools(_pages([[]]))("points.detail", {"node_key": node_key})


async def test_without_an_upstream_the_cross_module_reads_say_so() -> None:
    """验证未接入业务服务时跨模块只读工具均显式报错。"""
    calls: list[tuple[str, dict[str, object]]] = [
        ("dashboards.list", {}),
        ("datasets.list_tables", {}),
        (
            "datasets.read_columns",
            {"table_id": "0190a000-0000-7000-8000-000000000001"},
        ),
        ("assets.search", {}),
        ("points.detail", {"node_key": f"{SOURCE_ID}:K1"}),
    ]
    for name, arguments in calls:
        with pytest.raises(UnknownServerTool, match="业务面"):
            await ServerTools()(name, dict(arguments))
