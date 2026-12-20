"""验证采集点位接口的批量创建、编码唯一性与寻址串校验契约。"""

import httpx
import pytest
from conftest import CollectFakes
from unit.collect_fakes import ACTION_VALIDATE

from integration.collect_helpers import (
    PLAN,
    POINTS,
    create_points,
    create_source,
    envelope,
    payload,
    point_item,
)
from platform_server.settings import Settings

pytestmark = pytest.mark.requires_postgres


def accept_all(collect_fakes: CollectFakes, *addresses: str) -> None:
    """让假的采集侧把这些寻址串都判为合法。

    Args: collect_fakes, addresses。
    """
    collect_fakes.bus.replies[ACTION_VALIDATE] = {
        "status": "ok",
        "data": {
            "results": [
                {"address": address, "is_valid": True} for address in addresses
            ]
        },
    }


async def test_a_batch_of_one_answers_201_with_a_location(
    app_client: httpx.AsyncClient,
) -> None:
    """验证单条点位创建返回 201 与资源位置头。Args: app_client。"""
    source = await create_source(app_client)
    response = await app_client.post(
        POINTS, json={"source_id": source["id"], "items": [point_item()]}
    )
    assert response.status_code == 201
    created = payload(response)["items"][0]
    assert response.headers["Location"] == f"{POINTS}/{created['id']}"


async def test_a_batch_of_many_gives_no_location(
    app_client: httpx.AsyncClient,
) -> None:
    """验证批量创建多条点位时不返回单个资源位置头。Args: app_client。"""
    source = await create_source(app_client)
    response = await app_client.post(
        POINTS,
        json={
            "source_id": source["id"],
            "items": [point_item("a"), point_item("b")],
        },
    )
    assert response.status_code == 201
    assert "Location" not in response.headers


async def test_a_point_carries_its_node_key(
    app_client: httpx.AsyncClient,
) -> None:
    """验证创建后的点位包含数据源与编码组成的节点键。Args: app_client。"""
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    assert batch["items"][0]["node_key"] == f"{source['id']}:outlet_temp"


async def test_symbol_codes_survive_batch_storage_listing_and_plan(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    settings: Settings,
) -> None:
    """验证含特殊符号的点位编码在创建、列表与计划中保持一致。

    Args: app_client, collect_fakes, settings。
    """
    source = await create_source(app_client)
    address = "ns=2;s=RS_HYGS_DLZX_1#PRESSUREPUMP_FREQ"
    codes = ["RS_HYGS_DLZX_1#PRESSUREPUMP_FREQ", address]
    accept_all(collect_fakes, address)
    created = await create_points(
        app_client,
        source["id"],
        *(point_item(code, address=address) for code in codes),
    )
    assert [check["status"] for check in created["address_checks"]] == [
        "passed"
    ]
    listed = await app_client.get(POINTS, params={"source_id": source["id"]})
    assert listed.status_code == 200
    expected = [(code, address, f"{source['id']}:{code}") for code in codes]
    for points in (created["items"], payload(listed)["items"]):
        assert [
            (point["code"], point["address"], point["node_key"])
            for point in points
        ] == expected
    response = await app_client.get(
        PLAN,
        headers={"X-Service-Key": settings.edge_service_key.get_secret_value()},
    )
    assert response.status_code == 200
    planned_source = next(
        item
        for item in payload(response)["sources"]
        if item["source_id"] == source["id"]
    )
    assert [
        (point["point_code"], point["address"])
        for point in planned_source["points"]
    ] == [(code, address) for code in codes]


async def test_an_unanswered_address_is_reported_unverified(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未获得校验响应的寻址串标记为未校验。Args: app_client。"""
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    check = batch["address_checks"][0]
    assert check["address"] == "ns=2;s=outlet_temp"
    assert check["status"] == "unverified"
    assert check["detail"] is not None


async def test_an_accepted_address_is_reported_passed(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证校验通过的寻址串标记为已通过。Args: app_client, collect_fakes。"""
    source = await create_source(app_client)
    accept_all(collect_fakes, "ns=2;s=outlet_temp")
    batch = await create_points(app_client, source["id"])
    assert batch["address_checks"][0]["status"] == "passed"


async def test_a_rejected_address_blocks_the_whole_batch(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证任一寻址串校验失败时拒绝并回滚整批点位创建。

    Args: app_client, collect_fakes。
    """
    source = await create_source(app_client)
    collect_fakes.bus.replies[ACTION_VALIDATE] = {
        "status": "ok",
        "data": {
            "results": [
                {"address": "ns=2;s=a", "is_valid": True},
                {
                    "address": "ns=2;s=b",
                    "is_valid": False,
                    "detail": "BadNodeIdUnknown",
                },
            ]
        },
    }
    response = await app_client.post(
        POINTS,
        json={
            "source_id": source["id"],
            "items": [point_item("a"), point_item("b")],
        },
    )
    assert response.status_code == 400
    body = envelope(response)
    assert body["code"] == 41111
    assert body["details"][0]["field"] == "items[1].address"
    listed = await app_client.get(POINTS, params={"source_id": source["id"]})
    assert payload(listed)["items"] == []


async def test_a_duplicate_code_inside_one_batch_points_at_it(
    app_client: httpx.AsyncClient,
) -> None:
    """验证同一批次内编码重复时返回 400 并定位冲突字段。Args: app_client。"""
    source = await create_source(app_client)
    response = await app_client.post(
        POINTS,
        json={
            "source_id": source["id"],
            "items": [point_item("temp"), point_item("temp")],
        },
    )
    assert response.status_code == 400
    assert envelope(response)["details"][0]["field"] == "items[1].code"


async def test_a_code_already_taken_by_the_source_is_a_conflict(
    app_client: httpx.AsyncClient,
) -> None:
    """验证同一数据源下重复点位编码返回 409 冲突。Args: app_client。"""
    source = await create_source(app_client)
    await create_points(app_client, source["id"])
    response = await app_client.post(
        POINTS, json={"source_id": source["id"], "items": [point_item()]}
    )
    assert response.status_code == 409
    assert envelope(response)["code"] == 41104


async def test_the_same_code_under_another_source_is_allowed(
    app_client: httpx.AsyncClient,
) -> None:
    """验证不同数据源下允许使用相同的点位编码。Args: app_client。"""
    first = await create_source(app_client, code="line-1")
    second = await create_source(app_client, code="line-2")
    await create_points(app_client, first["id"])
    batch = await create_points(app_client, second["id"])
    assert batch["items"][0]["code"] == "outlet_temp"


async def test_points_for_an_unknown_source_read_back_404(
    app_client: httpx.AsyncClient,
) -> None:
    """验证为不存在的数据源创建点位返回 404。Args: app_client。"""
    missing = "0192f0c0-0000-7000-8000-00000000dead"
    response = await app_client.post(
        POINTS, json={"source_id": missing, "items": [point_item()]}
    )
    assert response.status_code == 404
    assert envelope(response)["code"] == 41101


async def test_an_empty_batch_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证空点位批次创建请求返回 400。Args: app_client。"""
    source = await create_source(app_client)
    response = await app_client.post(
        POINTS, json={"source_id": source["id"], "items": []}
    )
    assert response.status_code == 400


async def test_a_patch_without_an_address_skips_the_field_round_trip(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证更新非地址字段时不触发寻址串校验。

    Args: app_client, collect_fakes。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    collect_fakes.bus.sent.clear()
    response = await app_client.patch(
        f"{POINTS}/{batch['items'][0]['id']}", json={"name": "出口温度（新）"}
    )
    assert response.status_code == 200
    saved = payload(response)
    assert saved["point"]["name"] == "出口温度（新）"
    assert saved["address_check"] is None
    assert collect_fakes.bus.sent == []


async def test_a_patched_address_is_checked_again(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证修改点位寻址串时重新执行校验并返回结果。

    Args: app_client, collect_fakes。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    accept_all(collect_fakes, "ns=3;s=moved")
    response = await app_client.patch(
        f"{POINTS}/{batch['items'][0]['id']}", json={"address": "ns=3;s=moved"}
    )
    saved = payload(response)
    assert saved["point"]["address"] == "ns=3;s=moved"
    assert saved["address_check"]["status"] == "passed"


async def test_a_rejected_new_address_leaves_the_point_untouched(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证新寻址串校验被拒时保留点位原有地址。

    Args: app_client, collect_fakes。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    point_id = batch["items"][0]["id"]
    collect_fakes.bus.replies[ACTION_VALIDATE] = {
        "status": "ok",
        "data": {"results": [{"address": "ns=9;s=bad", "is_valid": False}]},
    }
    response = await app_client.patch(
        f"{POINTS}/{point_id}", json={"address": "ns=9;s=bad"}
    )
    assert response.status_code == 400
    listed = await app_client.get(POINTS, params={"source_id": source["id"]})
    assert payload(listed)["items"][0]["address"] == "ns=2;s=outlet_temp"


async def test_a_patch_cannot_rename_the_code(
    app_client: httpx.AsyncClient,
) -> None:
    """验证更新接口拒绝修改点位编码。Args: app_client。"""
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    response = await app_client.patch(
        f"{POINTS}/{batch['items'][0]['id']}", json={"code": "renamed"}
    )
    assert response.status_code == 400


async def test_deleting_an_unbound_point_answers_204(
    app_client: httpx.AsyncClient,
) -> None:
    """验证删除未绑定的点位返回 204。Args: app_client。"""
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    response = await app_client.delete(f"{POINTS}/{batch['items'][0]['id']}")
    assert response.status_code == 204


async def test_deleting_an_unknown_point_reads_back_404(
    app_client: httpx.AsyncClient,
) -> None:
    """验证删除不存在的点位返回 404。Args: app_client。"""
    missing = "0192f0c0-0000-7000-8000-00000000beef"
    response = await app_client.delete(f"{POINTS}/{missing}")
    assert response.status_code == 404
    assert envelope(response)["code"] == 41102


async def test_the_list_searches_by_name_and_by_code(
    app_client: httpx.AsyncClient,
) -> None:
    """验证点位列表支持按名称与编码关键字查询。Args: app_client。"""
    source = await create_source(app_client)
    await create_points(
        app_client,
        source["id"],
        point_item("outlet_temp", name="出口温度"),
        point_item("inlet_temp", name="进口温度"),
    )
    by_code = await app_client.get(POINTS, params={"q": "inlet"})
    assert [item["code"] for item in payload(by_code)["items"]] == [
        "inlet_temp"
    ]
    by_name = await app_client.get(POINTS, params={"q": "出口"})
    assert [item["code"] for item in payload(by_name)["items"]] == [
        "outlet_temp"
    ]


@pytest.mark.parametrize(
    ("code", "other_code"),
    [
        (r"Pump\Freq", "PumpFreq"),
        ("Pump%Freq", "PumpOtherFreq"),
        ("Pump_Freq", "PumpXFreq"),
    ],
    ids=["backslash", "percent", "underscore"],
)
async def test_code_queries_match_literal_symbols_case_insensitively(
    app_client: httpx.AsyncClient, code: str, other_code: str
) -> None:
    """验证编码关键字按字面符号不区分大小写匹配。

    Args: app_client, code, other_code。
    """
    source = await create_source(app_client)
    await create_points(
        app_client, source["id"], point_item(code), point_item(other_code)
    )
    for keyword in (code.lower(), code.lower()[4:]):
        for query in (
            {"q": keyword},
            {"q": keyword, "source_id": source["id"]},
        ):
            response = await app_client.get(POINTS, params=query)
            assert response.status_code == 200
            assert [item["code"] for item in payload(response)["items"]] == [
                code
            ]


async def test_the_list_is_ordered_the_same_way_twice(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重复查询点位列表返回一致的数据与稳定顺序。Args: app_client。"""
    source = await create_source(app_client)
    await create_points(
        app_client,
        source["id"],
        point_item("zeta"),
        point_item("alpha"),
        point_item("mid"),
    )
    first = await app_client.get(POINTS, params={"source_id": source["id"]})
    second = await app_client.get(POINTS, params={"source_id": source["id"]})
    assert payload(first) == payload(second)
    assert [item["code"] for item in payload(first)["items"]] == [
        "alpha",
        "mid",
        "zeta",
    ]


async def test_creating_points_broadcasts_a_plan_change(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证创建点位后发布计划变更通知。Args: app_client, collect_fakes。"""
    source = await create_source(app_client)
    collect_fakes.plans.published.clear()
    await create_points(app_client, source["id"])
    reasons = [item[1]["reason"] for item in collect_fakes.plans.published]
    assert reasons == ["point_changed"]
