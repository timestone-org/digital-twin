"""验证点位语义召回、更新作废、删除清理、权限校验与排序契约。"""

import uuid

import httpx
import pytest
from conftest import AppContext, SignHeaders
from integration.collect_helpers import (
    POINTS,
    SOURCES,
    create_points,
    create_source,
    point_item,
)
from pydantic import SecretStr
from sqlalchemy import text

from platform_server.ai_client import AiClient
from platform_server.apps.collect.crud import point_semantic
from platform_server.apps.collect.services.point_search import PointSearch

pytestmark = pytest.mark.requires_postgres


async def seeded(
    context: AppContext,
) -> tuple[str, list[point_semantic.PendingPoint]]:
    """创建测试数据源与点位并返回待索引条目。Args: context。"""
    source = await create_source(context.client)
    await create_points(
        context.client,
        source["id"],
        point_item("temp", name="出风口温度", description="一号机送风测温"),
        point_item("pressure", name="压力", unit="Pa"),
    )
    return source["id"], await point_semantic.pending(
        context.session, "model-a"
    )


def query(source: str, text_value: str = "送风热不热") -> dict[str, object]:
    """构造点位语义检索参数。Args: source, text_value。"""
    return {
        "source_id": uuid.UUID(source),
        "query": text_value,
        "signature": "model-a",
        "probe": [1.0, 0.0],
        "limit": 6,
    }


async def test_semantics_find_a_point_without_a_shared_keyword(
    app_context: AppContext,
) -> None:
    """验证无关键词重叠时仍能通过语义召回目标点位并过滤弱相关噪音。

    Args: app_context。
    """
    source, items = await seeded(app_context)
    for item in items:
        vector = [0.75, 0.6614] if "temp" in item.content else [0.50, 0.8660]
        await point_semantic.save(app_context.session, item, "model-a", vector)
    found, pending = await point_semantic.search(
        app_context.session, query(source)
    )
    assert [one["code"] for one in found] == ["temp"]
    assert pending == 0


async def test_exact_code_precedes_a_semantically_closer_candidate(
    app_context: AppContext,
) -> None:
    """验证精确编码匹配优先于语义更近的候选点位。Args: app_context。"""
    source, items = await seeded(app_context)
    for item in items:
        await point_semantic.save(
            app_context.session, item, "model-a", [1.0, 0.0]
        )
    found, _ = await point_semantic.search(
        app_context.session, query(source, "pressure")
    )
    assert found[0]["code"] == "pressure"
    assert found[0]["is_exact"] is True


async def test_edit_invalidates_old_embedding_and_late_result(
    app_context: AppContext,
) -> None:
    """验证编辑点位会使旧向量和迟到写入同时失效。Args: app_context。"""
    source, items = await seeded(app_context)
    item = next(one for one in items if "temp" in one.content)
    await point_semantic.save(app_context.session, item, "model-a", [1.0, 0.0])
    response = await app_context.client.patch(
        f"{POINTS}/{item.point_id}", json={"description": "改为冷凝器进口测温"}
    )
    assert response.status_code == 200
    await point_semantic.save(app_context.session, item, "model-a", [1.0, 0.0])
    found, pending = await point_semantic.search(
        app_context.session, query(source)
    )
    assert found == []
    assert pending == 2


async def test_source_edit_also_invalidates_its_point_vectors(
    app_context: AppContext,
) -> None:
    """验证编辑数据源会使所属点位的向量失效。Args: app_context。"""
    source, items = await seeded(app_context)
    for item in items:
        await point_semantic.save(
            app_context.session, item, "model-a", [1.0, 0.0]
        )
    response = await app_context.client.patch(
        f"{SOURCES}/{source}", json={"name": "二号机"}
    )
    assert response.status_code == 200
    found, pending = await point_semantic.search(
        app_context.session, query(source)
    )
    assert found == []
    assert pending == 2


async def test_deletion_removes_vectors_and_late_writes_cannot_resurrect(
    app_context: AppContext,
) -> None:
    """验证删除点位会移除向量且迟到写入无法恢复。Args: app_context。"""
    source, items = await seeded(app_context)
    item = items[0]
    await point_semantic.save(app_context.session, item, "model-a", [1.0, 0.0])
    response = await app_context.client.delete(f"{POINTS}/{item.point_id}")
    assert response.status_code == 204
    await point_semantic.save(app_context.session, item, "model-a", [1.0, 0.0])
    found, _ = await point_semantic.search(app_context.session, query(source))
    assert found == []
    assert (
        await app_context.session.scalar(
            text("SELECT count(*) FROM platform.collect_point_embeddings")
        )
        == 0
    )


async def test_model_spaces_are_never_mixed_and_failure_cannot_replace_success(
    app_context: AppContext,
) -> None:
    """验证不同模型空间相互隔离且失败不会覆盖成功结果。Args: app_context。"""
    source, items = await seeded(app_context)
    for item in items:
        await point_semantic.save(
            app_context.session, item, "model-b", [0.0, 1.0, 0.0]
        )
    found, pending = await point_semantic.search(
        app_context.session, query(source)
    )
    assert found == []
    assert pending == 2
    items = await point_semantic.pending(app_context.session, "model-a")
    item = next(one for one in items if "temp" in one.content)
    await point_semantic.save(app_context.session, item, "model-a", [1.0, 0.0])
    await point_semantic.save(app_context.session, item, "model-a", None)
    found, _ = await point_semantic.search(app_context.session, query(source))
    assert [one["code"] for one in found] == ["temp"]


async def test_missing_model_explicitly_returns_keyword_mode(
    app_context: AppContext,
) -> None:
    """验证缺少嵌入模型时明确返回关键词检索模式。Args: app_context。"""
    source, _ = await seeded(app_context)
    client = AiClient(
        "http://model.test",
        SecretStr("fixture"),
        transport=httpx.MockTransport(
            lambda _: httpx.Response(200, json={"code": 0, "data": None})
        ),
    )
    try:
        result = await PointSearch(app_context.sessions, client).search(
            "送风", uuid.UUID(source), 6
        )
    finally:
        await client.close()
    assert result.mode == "keyword"
    assert result.note is not None
    assert "未分配" in result.note
    assert result.pending_count == 0
    assert [one.code for one in result.items] == ["temp"]


async def test_one_search_finds_opcua_and_plc_with_distinct_sources(
    app_context: AppContext,
) -> None:
    """验证单次检索可同时召回不同协议来源的点位。Args: app_context。"""
    opcua_id, _ = await seeded(app_context)
    plc = await create_source(
        app_context.client,
        code="line-plc",
        name="二号线 PLC",
        protocol="modbus_tcp",
        endpoint="modbus.tcp://127.0.0.1:1502",
        read_mode="poll",
        is_enabled=False,
    )
    await create_points(
        app_context.client,
        plc["id"],
        point_item(
            "temp",
            name="出风口温度",
            address="holding:0:float32",
            data_type="float",
        ),
    )
    found = await PointSearch(app_context.sessions, None).search(
        "出风口温度", None, 6
    )
    sources = {one.source_id: one.source_protocol for one in found.items}
    assert sources == {
        uuid.UUID(opcua_id): "opcua",
        uuid.UUID(plc["id"]): "modbus_tcp",
    }
    assert len({one.node_key for one in found.items}) == 2
    plc_only = await PointSearch(app_context.sessions, None).search(
        "modbus_tcp", None, 6
    )
    assert [one.source_id for one in plc_only.items] == [uuid.UUID(plc["id"])]


async def test_an_http_point_is_not_labelled_opc_ua(
    app_context: AppContext,
) -> None:
    """验证 HTTP 点位不会被错误标记或召回为 OPC UA。Args: app_context。"""
    http = await create_source(
        app_context.client,
        code="weather-api",
        name="气象接口",
        protocol="http",
        endpoint="https://api.example.test/readings",
        read_mode="poll",
        options_json={"auth_type": "none"},
        is_enabled=False,
    )
    await create_points(
        app_context.client,
        http["id"],
        point_item("temp", name="室外温度", address="/temp"),
    )
    pending = await point_semantic.pending(app_context.session, "model-a")
    contents = [one.content for one in pending]
    assert contents, "HTTP 点位没有进待嵌入清单"
    assert all("OPC UA" not in one for one in contents)
    assert any("HTTP" in one for one in contents)
    found = await PointSearch(app_context.sessions, None).search(
        "OPC UA", None, 6
    )
    assert [one.source_id for one in found.items] == []


async def test_description_roundtrips_and_explicit_null_clears(
    app_context: AppContext,
) -> None:
    """验证点位描述可正常读写且显式空值可清空。Args: app_context。"""
    source, items = await seeded(app_context)
    response = await app_context.client.get(
        POINTS, params={"source_id": source}
    )
    assert response.status_code == 200
    rows = response.json()["data"]["items"]
    assert (
        next(one for one in rows if one["code"] == "temp")["description"]
        == "一号机送风测温"
    )
    item = next(one for one in items if "temp" in one.content)
    response = await app_context.client.patch(
        f"{POINTS}/{item.point_id}", json={"description": None}
    )
    assert response.status_code == 200
    assert response.json()["data"]["point"]["description"] is None


@pytest.mark.parametrize(
    "parameters",
    [
        {"q": ""},
        {"q": " "},
        {"q": "x" * 301},
        {"q": "温度", "limit": 101},
        {"q": "温度", "limit": 0},
        {"q": "温度", "limit": -1},
        {"q": "温度", "source_id": "../x"},
    ],
)
async def test_search_rejects_unbounded_or_invalid_input(
    app_context: AppContext, parameters: dict[str, str | int]
) -> None:
    """验证检索接口拒绝越界或非法的查询参数。Args: app_context, parameters。"""
    response = await app_context.client.get(
        "/api/v1/platform/collect-point-matches", params=parameters
    )
    assert response.status_code == 400


async def test_knowledge_permission_does_not_grant_access_to_point_search(
    app_context: AppContext, sign: SignHeaders
) -> None:
    """验证知识库权限不能访问点位检索接口。Args: app_context, sign。"""
    response = await app_context.client.get(
        "/api/v1/platform/collect-point-matches",
        params={"q": "温度"},
        headers=sign(codes=["knowledge:use"]),
    )
    assert response.status_code == 403


async def test_read_only_collect_permission_can_use_search(
    app_context: AppContext, sign: SignHeaders
) -> None:
    """验证只读采集权限可以正常调用点位检索接口。Args: app_context, sign。"""
    response = await app_context.client.get(
        "/api/v1/platform/collect-point-matches",
        params={"q": "不存在的点位"},
        headers=sign(codes=["collect:view"]),
    )
    assert response.status_code == 200
    assert response.json()["data"]["items"] == []
    assert response.json()["data"]["mode"] == "keyword"


async def test_multi_token_keyword_search_matches_compact_chinese_names(
    app_context: AppContext,
) -> None:
    """验证多词关键词检索可匹配紧凑中文点位名称。Args: app_context。"""
    source = await create_source(app_context.client)
    await create_points(
        app_context.client,
        source["id"],
        point_item("KY_AI_LQXHSX_FT", name="空压系统循环水箱液位"),
        point_item("KY_AS_LQXHSX_LT_Hset", name="空压循环水箱高液位设定"),
        point_item("KY_AS_LQT_CS_TT_Hset", name="空压冷却塔出水温度高报警设定"),
        point_item("PT00805_K8", name="空调系统_K08_3#机房冷冻供水压力"),
    )
    found = await PointSearch(app_context.sessions, None).search(
        "空压系统 循环水箱 液位", uuid.UUID(source["id"]), 6
    )
    assert [one.code for one in found.items[:2]] == [
        "KY_AI_LQXHSX_FT",
        "KY_AS_LQXHSX_LT_Hset",
    ]
    limit_found = await PointSearch(app_context.sessions, None).search(
        "冷却塔 出水温度 高报警 设定", uuid.UUID(source["id"]), 6
    )
    assert [one.code for one in limit_found.items] == ["KY_AS_LQT_CS_TT_Hset"]


async def test_full_lexical_match_ranks_above_unrelated_indexed_semantic_hit(
    app_context: AppContext,
) -> None:
    """验证完整词法匹配排在无关语义命中之前。Args: app_context。"""
    source = await create_source(app_context.client)
    await create_points(
        app_context.client,
        source["id"],
        point_item("KY_AI_LQXHSX_FT", name="空压系统循环水箱液位"),
        point_item("KY_PA_CQG1_PT", name="1#空压机产气储气罐压力"),
        point_item("KY_DA_CQG1_PT_Alm", name="1#储气罐压力变送器故障"),
        point_item("PT00805_K8", name="空调系统_K08_3#机房冷冻供水压力"),
    )
    items = await point_semantic.pending(app_context.session, "model-a")
    for item in items:
        if "PT00805_K8" in item.content or "KY_DA_CQG1_PT_Alm" in item.content:
            await point_semantic.save(
                app_context.session, item, "model-a", [1.0, 0.0]
            )
    found, pending = await point_semantic.search(
        app_context.session,
        query(source["id"], "空压系统 循环水箱 液位"),
    )
    assert pending == 2
    assert found[0]["code"] == "KY_AI_LQXHSX_FT"
    tank_found, _ = await point_semantic.search(
        app_context.session,
        query(source["id"], "空压机 储气罐 压力"),
    )
    assert tank_found[0]["code"] == "KY_PA_CQG1_PT"
