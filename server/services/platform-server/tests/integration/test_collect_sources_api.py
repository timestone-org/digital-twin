"""验证数据源接口的状态码、凭据脱敏、删除守卫与计划变更广播契约。"""

import httpx
import pytest
from conftest import CollectFakes

from integration.collect_helpers import (
    POINTS,
    SOURCES,
    create_points,
    create_source,
    envelope,
    payload,
    source_body,
)
from platform_server.realtime import RealtimeClient

pytestmark = pytest.mark.requires_postgres


async def test_a_new_source_answers_201_with_a_location(
    app_client: httpx.AsyncClient,
) -> None:
    """验证新建数据源返回 201 与资源位置头。Args: app_client。"""
    response = await app_client.post(SOURCES, json=source_body())
    assert response.status_code == 201
    created = payload(response)
    assert response.headers["Location"] == f"{SOURCES}/{created['id']}"
    assert created["code"] == "line-1"
    assert created["point_count"] == 0


async def test_a_credential_never_comes_back(
    app_client: httpx.AsyncClient,
) -> None:
    """验证数据源响应仅标记凭据是否存在而不回显明文。Args: app_client。"""
    created = await create_source(app_client, credential="s3cr3t-p@ss")
    assert created["has_credential"] is True
    assert "credential" not in created
    assert "s3cr3t" not in httpx.Response(200, json=created).text


async def test_a_source_without_a_credential_says_so(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未配置凭据的数据源返回无凭据标记。Args: app_client。"""
    created = await create_source(app_client)
    assert created["has_credential"] is False


async def test_a_duplicate_code_is_a_conflict(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重复的数据源编码返回 409 冲突。Args: app_client。"""
    await create_source(app_client)
    response = await app_client.post(SOURCES, json=source_body())
    assert response.status_code == 409
    assert envelope(response)["code"] == 41103


async def test_an_unknown_protocol_is_refused_by_the_schema(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未知协议类型被拒绝并返回 400。Args: app_client。"""
    response = await app_client.post(SOURCES, json=source_body(protocol="s7"))
    assert response.status_code == 400


async def test_a_modbus_tcp_source_round_trips_disabled(
    app_client: httpx.AsyncClient,
) -> None:
    """验证禁用状态的 Modbus TCP 数据源可正常创建与回读。Args: app_client。"""
    response = await app_client.post(
        SOURCES,
        json=source_body(
            protocol="modbus_tcp",
            endpoint="modbus.tcp://127.0.0.1:1502",
            read_mode="poll",
            is_enabled=False,
        ),
    )
    assert response.status_code == 201
    created = payload(response)
    assert created["protocol"] == "modbus_tcp"
    assert created["is_enabled"] is False


async def test_a_modbus_source_cannot_exceed_the_polling_safety_floor(
    app_client: httpx.AsyncClient,
) -> None:
    """验证 Modbus 数据源拒绝低于安全下限的轮询间隔。Args: app_client。"""
    response = await app_client.post(
        SOURCES,
        json=source_body(
            protocol="modbus_tcp",
            endpoint="modbus.tcp://127.0.0.1:1502",
            read_mode="poll",
            poll_interval_ms=100,
            is_enabled=False,
        ),
    )
    assert response.status_code == 400


async def test_a_too_fast_poll_interval_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证过快的轮询间隔被拒绝并返回 400。Args: app_client。"""
    response = await app_client.post(
        SOURCES, json=source_body(poll_interval_ms=10)
    )
    assert response.status_code == 400


async def test_an_unknown_source_reads_back_404(
    app_client: httpx.AsyncClient,
) -> None:
    """验证查询不存在的数据源返回 404。Args: app_client。"""
    missing = "0192f0c0-0000-7000-8000-00000000dead"
    response = await app_client.get(f"{SOURCES}/{missing}")
    assert response.status_code == 404
    assert envelope(response)["code"] == 41101


async def test_a_patch_leaves_untouched_fields_alone(
    app_client: httpx.AsyncClient,
) -> None:
    """验证局部更新数据源时保留未传入字段的原值。Args: app_client。"""
    created = await create_source(app_client)
    response = await app_client.patch(
        f"{SOURCES}/{created['id']}", json={"name": "一号线 PLC（备）"}
    )
    assert response.status_code == 200
    updated = payload(response)
    assert updated["name"] == "一号线 PLC（备）"
    assert updated["endpoint"] == created["endpoint"]
    assert updated["read_mode"] == created["read_mode"]


async def test_a_patch_cannot_rename_the_code(
    app_client: httpx.AsyncClient,
) -> None:
    """验证更新数据源接口拒绝修改编码。Args: app_client。"""
    created = await create_source(app_client)
    response = await app_client.patch(
        f"{SOURCES}/{created['id']}", json={"code": "line-2"}
    )
    assert response.status_code == 400


async def test_clearing_the_credential_flips_the_flag(
    app_client: httpx.AsyncClient,
) -> None:
    """验证清空凭据后更新有无凭据标记。Args: app_client。"""
    created = await create_source(app_client, credential="s3cr3t")
    response = await app_client.patch(
        f"{SOURCES}/{created['id']}", json={"credential": None}
    )
    assert payload(response)["has_credential"] is False


async def test_an_explicit_null_on_a_non_nullable_field_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证非空字段传入空值时返回 400。Args: app_client。"""
    created = await create_source(app_client)
    response = await app_client.patch(
        f"{SOURCES}/{created['id']}", json={"name": None}
    )
    assert response.status_code == 400


async def test_deleting_an_empty_source_answers_204(
    app_client: httpx.AsyncClient,
) -> None:
    """验证删除无点位的数据源返回 204 且无响应体。Args: app_client。"""
    created = await create_source(app_client)
    response = await app_client.delete(f"{SOURCES}/{created['id']}")
    assert response.status_code == 204
    assert response.content == b""


async def test_deleting_a_source_that_still_has_points_is_a_conflict(
    app_client: httpx.AsyncClient,
) -> None:
    """验证默认删除仍含点位的数据源返回 409 冲突。Args: app_client。"""
    created = await create_source(app_client)
    await create_points(app_client, created["id"])
    response = await app_client.delete(f"{SOURCES}/{created['id']}")
    assert response.status_code == 409
    assert envelope(response)["code"] == 41106


async def test_the_list_counts_the_points_of_each_source(
    app_client: httpx.AsyncClient,
) -> None:
    """验证数据源列表正确统计每个数据源的点位数量。Args: app_client。"""
    created = await create_source(app_client)
    await create_points(app_client, created["id"])
    response = await app_client.get(SOURCES)
    listed = payload(response)
    found = [item for item in listed["items"] if item["id"] == created["id"]]
    assert found[0]["point_count"] == 1


async def test_the_list_filters_by_keyword(
    app_client: httpx.AsyncClient,
) -> None:
    """验证数据源列表支持按关键字过滤。Args: app_client。"""
    await create_source(app_client, code="line-1", name="一号线")
    await create_source(app_client, code="line-2", name="二号线")
    response = await app_client.get(SOURCES, params={"q": "line-2"})
    codes = [item["code"] for item in payload(response)["items"]]
    assert codes == ["line-2"]


@pytest.mark.parametrize(
    ("keyword", "expected"),
    [("plc_1", ["plc_1"]), ("%", [])],
    ids=["underscore", "percent"],
)
async def test_the_keyword_takes_wildcards_literally(
    app_client: httpx.AsyncClient, keyword: str, expected: list[str]
) -> None:
    """验证关键字中的通配符按字面字符匹配。

    Args: app_client, keyword, expected。
    """
    await create_source(app_client, code="plc_1", name="一号")
    await create_source(app_client, code="plcx1", name="二号")
    response = await app_client.get(SOURCES, params={"q": keyword})
    codes = [item["code"] for item in payload(response)["items"]]
    assert codes == expected


async def test_the_list_filters_by_protocol(
    app_client: httpx.AsyncClient,
) -> None:
    """验证数据源列表支持按协议类型过滤。Args: app_client。"""
    await create_source(app_client)
    response = await app_client.get(SOURCES, params={"protocol": "modbus"})
    assert payload(response)["items"] == []


async def test_a_page_size_over_the_cap_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证超出上限的分页大小被拒绝并返回 400。Args: app_client。"""
    response = await app_client.get(SOURCES, params={"size": 500})
    assert response.status_code == 400


async def test_created_source_topic_is_available_before_201(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证创建数据源返回成功前已注册对应实时主题。

    Args: app_client, collect_fakes。
    """
    created = await create_source(app_client)
    assert collect_fakes.topics == [
        {
            "topic": f"collect:{created['id']}",
            "required_code": "collect:view",
            "publisher": "platform-collect",
        }
    ]


async def test_creating_a_source_broadcasts_a_plan_change(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证创建数据源后发布计划变更通知。Args: app_client, collect_fakes。"""
    await create_source(app_client)
    channels = [item[0] for item in collect_fakes.plans.published]
    reasons = [item[1]["reason"] for item in collect_fakes.plans.published]
    assert channels == ["collect:plan:changed"]
    assert reasons == ["source_changed"]


async def test_a_rejected_create_broadcasts_nothing(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证创建失败的数据源请求不发布计划变更通知。

    Args: app_client, collect_fakes。
    """
    await create_source(app_client)
    collect_fakes.plans.published.clear()
    await app_client.post(SOURCES, json=source_body())
    assert collect_fakes.plans.published == []


async def test_the_same_idempotency_key_creates_only_one_source(
    app_client: httpx.AsyncClient,
) -> None:
    """验证相同幂等键重复创建时只产生一个数据源。Args: app_client。"""
    headers = {"Idempotency-Key": "create-source-1"}
    first = await app_client.post(SOURCES, json=source_body(), headers=headers)
    second = await app_client.post(SOURCES, json=source_body(), headers=headers)
    assert first.status_code == 201
    assert second.status_code == 201
    assert payload(first)["id"] == payload(second)["id"]


async def test_a_source_reads_back_by_id(
    app_client: httpx.AsyncClient,
) -> None:
    """验证可按数据源标识查询详情。Args: app_client。"""
    created = await create_source(app_client)
    response = await app_client.get(f"{SOURCES}/{created['id']}")
    assert response.status_code == 200
    assert payload(response)["code"] == created["code"]


async def test_the_list_filters_by_enabled_state(
    app_client: httpx.AsyncClient,
) -> None:
    """验证数据源列表支持按启用状态过滤。Args: app_client。"""
    await create_source(app_client, code="line-1", is_enabled=True)
    await create_source(app_client, code="line-2", is_enabled=False)
    response = await app_client.get(SOURCES, params={"is_enabled": "false"})
    codes = [item["code"] for item in payload(response)["items"]]
    assert codes == ["line-2"]


async def test_description_and_username_round_trip(
    app_client: httpx.AsyncClient,
) -> None:
    """验证数据源备注与用户名支持创建后完整回读。Args: app_client。"""
    source = await create_source(
        app_client, description="一号车间的主 PLC", username="operator"
    )
    assert source["description"] == "一号车间的主 PLC"
    assert source["username"] == "operator"
    read = await app_client.get(f"{SOURCES}/{source['id']}")
    assert payload(read)["description"] == "一号车间的主 PLC"
    assert payload(read)["username"] == "operator"


async def test_a_null_clears_the_description_and_username(
    app_client: httpx.AsyncClient,
) -> None:
    """验证传入空值可清空数据源备注与用户名。Args: app_client。"""
    source = await create_source(
        app_client, description="备注", username="operator"
    )
    response = await app_client.patch(
        f"{SOURCES}/{source['id']}",
        json={"description": None, "username": None},
    )
    assert response.status_code == 200
    assert payload(response)["description"] is None
    assert payload(response)["username"] is None


async def test_force_delete_takes_the_points_with_the_source(
    app_client: httpx.AsyncClient,
) -> None:
    """验证强制删除数据源会同时删除其下属点位。Args: app_client。"""
    source = await create_source(app_client)
    await create_points(app_client, source["id"])
    refused = await app_client.delete(f"{SOURCES}/{source['id']}")
    assert refused.status_code == 409
    forced = await app_client.delete(
        f"{SOURCES}/{source['id']}", params={"force": "true"}
    )
    assert forced.status_code == 204
    listed = await app_client.get(POINTS, params={"source_id": source["id"]})
    assert payload(listed)["items"] == []


async def test_topic_registration_failure_keeps_source_creation_successful(
    app_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证实时主题注册失败不阻断数据源创建。Args: app_client, monkeypatch。"""

    async def blocked(
        _hub: RealtimeClient, *, topic: str, required_code: str, publisher: str
    ) -> bool:
        """模拟实时主题声明失败并断言入参契约。

        Args: _hub, topic, required_code, publisher。
        """
        assert topic.startswith("collect:")
        assert required_code == "collect:view"
        assert publisher == "platform-collect"
        return False

    monkeypatch.setattr(RealtimeClient, "declare", blocked)
    response = await app_client.post(SOURCES, json=source_body())
    assert response.status_code == 201
    assert (
        await app_client.get(response.headers["Location"])
    ).status_code == 200
