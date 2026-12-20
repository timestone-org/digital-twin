"""验证采集数据源测试、地址空间浏览、证书发现与点位写值契约。"""

import logging
from collections.abc import Mapping
from typing import Any

import httpx
import pytest
from conftest import CollectFakes
from unit.collect_fakes import (
    ACTION_BROWSE,
    ACTION_BROWSE_SUBTREE,
    ACTION_READ,
    ACTION_WRITE,
)

from collectwire.commands import ACTION_DISCOVER_CERTIFICATE
from integration.collect_helpers import (
    POINTS,
    SOURCES,
    create_points,
    create_source,
    envelope,
    payload,
    point_item,
)
from lib.errors import DependencyUnavailable

pytestmark = pytest.mark.requires_postgres

WRITE_KEY = {"Idempotency-Key": "write-1"}  # 默认写值幂等请求头


async def test_a_reachable_source_answers_200_with_a_verdict(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证可达数据源的连通测试返回可达结果。

    Args: app_client, collect_fakes。
    """
    source = await create_source(app_client)
    collect_fakes.bus.replies[ACTION_READ] = {
        "status": "ok",
        "data": {"samples": []},
    }
    response = await app_client.post(f"{SOURCES}/{source['id']}:test")
    assert response.status_code == 200
    result = payload(response)
    assert result["is_reachable"] is True
    assert result["detail"] is None


async def test_an_offline_source_is_a_verdict_not_an_error(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证离线数据源在连通测试中返回不可达判定而非错误状态码。

    Args: app_client, collect_fakes。
    """
    source = await create_source(app_client)
    collect_fakes.bus.replies[ACTION_READ] = {
        "status": "error",
        "reason": "source_offline",
    }
    response = await app_client.post(f"{SOURCES}/{source['id']}:test")
    assert response.status_code == 200
    result = payload(response)
    assert result["is_reachable"] is False
    assert result["detail"] == "采集侧还没连上这个数据源"


async def test_a_silent_collector_is_reported_as_unreachable(
    app_client: httpx.AsyncClient,
) -> None:
    """验证采集侧无响应时连通测试返回不可达说明。

    Args: app_client。
    """
    source = await create_source(app_client)
    response = await app_client.post(f"{SOURCES}/{source['id']}:test")
    result = payload(response)
    assert result["is_reachable"] is False
    assert result["detail"] == "采集侧没有答复，请先确认采集进程在运行"


async def test_browsing_asks_the_collector_and_maps_the_items(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证浏览请求转发至采集侧并正确映射节点信息。

    Args: app_client, collect_fakes。
    """
    source = await create_source(app_client)
    collect_fakes.bus.replies[ACTION_BROWSE] = {
        "status": "ok",
        "data": {
            "items": [
                {
                    "address": "ns=2;s=Temp1",
                    "name": "出口温度",
                    "has_children": False,
                    "is_variable": True,
                    "data_type": "float",
                }
            ]
        },
    }
    response = await app_client.post(
        f"{SOURCES}/{source['id']}:browse", json={"parent": "ns=2;s=Root"}
    )
    assert response.status_code == 200
    item = payload(response)["items"][0]
    assert item["address"] == "ns=2;s=Temp1"
    assert item["data_type"] == "float"
    envelope_sent = collect_fakes.bus.envelopes_of(ACTION_BROWSE)[0]
    assert envelope_sent["parent"] == "ns=2;s=Root"
    assert envelope_sent["source_id"] == source["id"]


async def test_browsing_preserves_a_bounded_page_and_continuation(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证浏览请求透传分页上限与续页令牌并返回下一页标记。

    Args: app_client, collect_fakes。
    """
    source = await create_source(app_client)
    collect_fakes.bus.replies[ACTION_BROWSE] = {
        "status": "ok",
        "data": {"items": [], "continuation_token": "next"},
    }
    response = await app_client.post(
        f"{SOURCES}/{source['id']}:browse",
        json={
            "parent": "ns=2;s=Root",
            "limit": 100,
            "continuation_token": "previous",
        },
    )
    assert response.status_code == 200
    result = payload(response)
    assert result["continuation_token"] == "next"
    assert result["has_more"] is True
    sent = collect_fakes.bus.envelopes_of(ACTION_BROWSE)[0]
    assert sent["limit"] == 100
    assert sent["continuation_token"] == "previous"


async def test_a_legacy_browser_never_silently_truncates_a_large_folder(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证未分页浏览遇到超大目录时明确报错而不静默截断。

    Args: app_client, collect_fakes。
    """
    source = await create_source(app_client)
    collect_fakes.bus.replies[ACTION_BROWSE] = {
        "status": "ok",
        "data": {"items": [{"address": "ns=2;s=Temp"}] * 201},
    }
    response = await app_client.post(
        f"{SOURCES}/{source['id']}:browse", json={"parent": "ns=2;s=Root"}
    )
    assert response.status_code == 400
    assert "刷新页面" in envelope(response)["message"]
    sent = collect_fakes.bus.envelopes_of(ACTION_BROWSE)[0]
    assert "limit" not in sent
    assert "continuation_token" not in sent


@pytest.mark.parametrize("limit", [0, 501], ids=["zero", "over-limit"])
async def test_browsing_rejects_unbounded_pages_before_enqueue(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes, limit: int
) -> None:
    """验证非法分页上限在下发命令前即被拒绝。

    Args: app_client, collect_fakes, limit。
    """
    source = await create_source(app_client)
    response = await app_client.post(
        f"{SOURCES}/{source['id']}:browse", json={"limit": limit}
    )
    assert response.status_code == 400
    assert collect_fakes.bus.envelopes_of(ACTION_BROWSE) == []


async def test_browsing_an_unsupported_protocol_is_not_an_empty_tree(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证不支持浏览的协议返回明确错误码而非空节点列表。

    Args: app_client, collect_fakes。
    """
    source = await create_source(app_client)
    collect_fakes.bus.replies[ACTION_BROWSE] = {
        "status": "error",
        "reason": "browse_unsupported",
    }
    response = await app_client.post(
        f"{SOURCES}/{source['id']}:browse", json={}
    )
    assert response.status_code == 400
    assert envelope(response)["code"] == 41112


async def test_modbus_browse_is_rejected_before_command_enqueue(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证 Modbus 数据源浏览请求在下发前即被拒绝。

    Args: app_client, collect_fakes。
    """
    source = await create_source(
        app_client,
        protocol="modbus_tcp",
        endpoint="modbus.tcp://127.0.0.1:1502",
        read_mode="poll",
        is_enabled=False,
    )
    response = await app_client.post(
        f"{SOURCES}/{source['id']}:browse", json={}
    )
    assert response.status_code == 400
    assert collect_fakes.bus.envelopes_of(ACTION_BROWSE) == []


async def test_browsing_a_silent_collector_answers_503(
    app_client: httpx.AsyncClient,
) -> None:
    """验证采集侧无响应时浏览接口返回 503。

    Args: app_client。
    """
    source = await create_source(app_client)
    response = await app_client.post(
        f"{SOURCES}/{source['id']}:browse", json={}
    )
    assert response.status_code == 503
    assert envelope(response)["code"] == 51101


async def test_a_subtree_comes_back_in_one_call_with_its_layers(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证子树浏览单次返回多层节点并保留父级关系。

    Args: app_client, collect_fakes。
    """
    source = await create_source(app_client)
    collect_fakes.bus.replies[ACTION_BROWSE_SUBTREE] = {
        "status": "ok",
        "data": {
            "items": [
                {
                    "parent": "ns=2;s=Ch",
                    "address": "ns=2;s=Ch.Dev",
                    "name": "Dev",
                    "has_children": True,
                    "is_variable": False,
                },
                {
                    "parent": "ns=2;s=Ch.Dev",
                    "address": "ns=2;s=Ch.Dev.Temp",
                    "name": "出口温度",
                    "has_children": False,
                    "is_variable": True,
                },
            ],
            "is_truncated": False,
        },
    }
    response = await app_client.post(
        f"{SOURCES}/{source['id']}:browse-subtree",
        json={"parent": "ns=2;s=Ch"},
    )
    assert response.status_code == 200
    result = payload(response)
    assert result["is_truncated"] is False
    assert [one["parent"] for one in result["items"]] == [
        "ns=2;s=Ch",
        "ns=2;s=Ch.Dev",
    ]
    assert (
        collect_fakes.bus.envelopes_of(ACTION_BROWSE_SUBTREE)[0]["parent"]
        == "ns=2;s=Ch"
    )


async def test_a_truncated_subtree_says_so_instead_of_looking_complete(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证子树结果被截断时如实返回截断标志。

    Args: app_client, collect_fakes。
    """
    source = await create_source(app_client)
    collect_fakes.bus.replies[ACTION_BROWSE_SUBTREE] = {
        "status": "ok",
        "data": {"items": [], "is_truncated": True},
    }
    response = await app_client.post(
        f"{SOURCES}/{source['id']}:browse-subtree", json={}
    )
    assert payload(response)["is_truncated"] is True


@pytest.mark.parametrize(
    "extra", [{"limit": 5}, {"continuation_token": "next-page"}]
)
async def test_a_subtree_refuses_paging_fields_it_would_ignore(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    extra: dict[str, object],
) -> None:
    """验证子树浏览接口拒绝不受支持的分页字段。

    Args: app_client, collect_fakes, extra。
    """
    source = await create_source(app_client)
    response = await app_client.post(
        f"{SOURCES}/{source['id']}:browse-subtree",
        json={"parent": None, **extra},
    )
    assert response.status_code == 400
    assert collect_fakes.bus.envelopes_of(ACTION_BROWSE_SUBTREE) == []


async def test_modbus_write_is_rejected_before_command_enqueue(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证 Modbus 点位写值请求在下发前即被拒绝。

    Args: app_client, collect_fakes。
    """
    source = await create_source(
        app_client,
        protocol="modbus_tcp",
        endpoint="modbus.tcp://127.0.0.1:1502",
        read_mode="poll",
        is_enabled=False,
    )
    points = await create_points(
        app_client,
        source["id"],
        point_item(address="holding:0:uint16", data_type="int"),
    )
    point_id = points["items"][0]["id"]
    response = await app_client.post(
        f"{POINTS}/{point_id}:write",
        json={"value": 9},
        headers=WRITE_KEY,
    )
    assert response.status_code == 400
    assert collect_fakes.bus.envelopes_of(ACTION_WRITE) == []


async def test_a_subtree_on_a_silent_collector_answers_503(
    app_client: httpx.AsyncClient,
) -> None:
    """验证采集侧无响应时子树浏览接口返回 503。

    Args: app_client。
    """
    source = await create_source(app_client)
    response = await app_client.post(
        f"{SOURCES}/{source['id']}:browse-subtree", json={}
    )
    assert response.status_code == 503


async def test_browsing_an_unknown_source_reads_back_404(
    app_client: httpx.AsyncClient,
) -> None:
    """验证浏览不存在的数据源返回 404。

    Args: app_client。
    """
    missing = "0192f0c0-0000-7000-8000-00000000dead"
    response = await app_client.post(f"{SOURCES}/{missing}:browse", json={})
    assert response.status_code == 404


async def test_a_write_without_an_idempotency_key_is_refused(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证缺少幂等键的点位写值请求被拒绝。

    Args: app_client, collect_fakes。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    collect_fakes.bus.replies[ACTION_WRITE] = {"status": "ok", "data": {}}
    response = await app_client.post(
        f"{POINTS}/{batch['items'][0]['id']}:write", json={"value": 21.5}
    )
    assert response.status_code == 400
    assert envelope(response)["code"] == 41114
    assert collect_fakes.bus.envelopes_of(ACTION_WRITE) == []


async def test_a_write_reaches_the_field_with_the_point_code(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证点位写值命令携带点位编码与目标值并正确返回结果。

    Args: app_client, collect_fakes。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    collect_fakes.bus.replies[ACTION_WRITE] = {"status": "ok", "data": {}}
    response = await app_client.post(
        f"{POINTS}/{batch['items'][0]['id']}:write",
        json={"value": 21.5},
        headers=WRITE_KEY,
    )
    assert response.status_code == 200
    result = payload(response)
    assert result["is_written"] is True
    assert result["node_key"] == f"{source['id']}:outlet_temp"
    sent = collect_fakes.bus.envelopes_of(ACTION_WRITE)[0]
    assert sent["point_code"] == "outlet_temp"
    assert sent["value"] == 21.5


def _logged(caplog: pytest.LogCaptureFixture, event: str) -> dict[str, object]:
    """取最后一条给定事件的日志载荷。Args: caplog, event。"""
    found = [
        record.payload  # pyright: ignore[reportAttributeAccessIssue]
        for record in caplog.records
        if record.getMessage() == event
    ]
    assert found, f"没有 {event} 日志"
    return found[-1]


async def test_a_write_log_names_who_wrote_it(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """验证点位写值日志记录操作用户标识。

    Args: app_client, collect_fakes, caplog。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    collect_fakes.bus.replies[ACTION_WRITE] = {"status": "ok", "data": {}}
    with caplog.at_level(logging.INFO, logger="platform.collect.field"):
        response = await app_client.post(
            f"{POINTS}/{batch['items'][0]['id']}:write",
            json={"value": 21.5},
            headers=WRITE_KEY,
        )
    assert response.status_code == 200
    logged = _logged(caplog, "collect_point_written")
    assert logged["user_id"] == app_client.headers["X-Auth-User-Id"]


async def test_a_config_change_log_names_who_made_it(
    app_client: httpx.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    """验证点位配置变更日志记录操作用户标识。

    Args: app_client, caplog。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    with caplog.at_level(logging.INFO, logger="platform.collect.point"):
        response = await app_client.delete(
            f"{POINTS}/{batch['items'][0]['id']}"
        )
    assert response.status_code == 204
    logged = _logged(caplog, "collect_point_deleted")
    assert logged["user_id"] == app_client.headers["X-Auth-User-Id"]


async def test_the_same_write_key_reaches_the_field_only_once(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证相同幂等键的重复写值请求仅下发一次。

    Args: app_client, collect_fakes。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    collect_fakes.bus.replies[ACTION_WRITE] = {"status": "ok", "data": {}}
    url = f"{POINTS}/{batch['items'][0]['id']}:write"
    await app_client.post(url, json={"value": 1}, headers=WRITE_KEY)
    second = await app_client.post(url, json={"value": 1}, headers=WRITE_KEY)
    assert second.status_code == 200
    assert len(collect_fakes.bus.envelopes_of(ACTION_WRITE)) == 1


async def test_a_write_timeout_is_reported_as_not_retryable(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证写值超时返回 503 且不触发自动重试。

    Args: app_client, collect_fakes。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    collect_fakes.bus.sent.clear()
    response = await app_client.post(
        f"{POINTS}/{batch['items'][0]['id']}:write",
        json={"value": 1},
        headers=WRITE_KEY,
    )
    assert response.status_code == 503
    assert envelope(response)["code"] == 51101
    assert len(collect_fakes.bus.envelopes_of(ACTION_WRITE)) == 1


async def test_a_refused_write_maps_to_its_own_code(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证采集侧明确拒绝的写值请求映射为对应业务错误码。

    Args: app_client, collect_fakes。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    collect_fakes.bus.replies[ACTION_WRITE] = {
        "status": "error",
        "reason": "write_unsupported",
    }
    response = await app_client.post(
        f"{POINTS}/{batch['items'][0]['id']}:write",
        json={"value": 1},
        headers=WRITE_KEY,
    )
    assert response.status_code == 400
    assert envelope(response)["code"] == 41113


@pytest.mark.parametrize(
    "reply",
    [
        "missing",
        "native-timeout",
        "network",
        "malformed",
        "legacy-driver-failed",
        "unknown-reason",
        "missing-status-with-reason",
        "bogus-status-with-reason",
    ],
)
async def test_an_unconfirmed_write_is_never_sent_again_with_the_same_key(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    monkeypatch: pytest.MonkeyPatch,
    reply: str,
) -> None:
    """验证结果未确认的写值请求使用同一幂等键时拒绝再次下发。

    Args: app_client, collect_fakes, monkeypatch, reply。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    url = f"{POINTS}/{batch['items'][0]['id']}:write"
    device: list[object] = []

    async def send(
        command: Mapping[str, Any], *, request_id: str, timeout_s: float
    ) -> dict[str, Any] | None:
        """模拟写值命令的不同未确认返回场景。

        Args: command, request_id, timeout_s。
        """
        del request_id, timeout_s
        assert command["action"] == ACTION_WRITE
        device.append(command["value"])
        if reply == "native-timeout":
            return {"status": "error", "reason": "write_outcome_unknown"}
        if reply == "network":
            raise DependencyUnavailable("本机假总线在等待回执时断开")
        if reply == "missing-status-with-reason":
            return {"reason": "source_offline"}
        if reply == "bogus-status-with-reason":
            return {"status": "unrecognized", "reason": "write_unsupported"}
        if reply == "malformed":
            return {"data": {}}
        if reply in ("legacy-driver-failed", "unknown-reason"):
            reason = (
                "driver_failed"
                if reply == "legacy-driver-failed"
                else "unrecognized"
            )
            return {"status": "error", "reason": reason}
        return None

    monkeypatch.setattr(collect_fakes.bus, "call", send)
    request = {"value": 31.25}
    initial = await app_client.post(url, json=request, headers=WRITE_KEY)
    repeated = await app_client.post(url, json=request, headers=WRITE_KEY)
    assert repeated.status_code == 409
    assert "未确认" in envelope(repeated)["message"]
    assert initial.status_code == 503
    assert envelope(initial)["code"] == 51101
    assert device == [31.25]


@pytest.mark.parametrize(
    ("reason", "status"),
    [
        ("write_unsupported", 400),
        ("write_rejected", 400),
        ("source_offline", 409),
        ("driver_not_connected", 409),
        ("point_not_loaded", 409),
        ("missing_point_code", 502),
        ("unknown_action", 502),
    ],
)
async def test_a_confirmed_write_refusal_releases_the_key(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    reason: str,
    status: int,
) -> None:
    """验证已确认拒绝的写值请求释放幂等键以便后续重试。

    Args: app_client, collect_fakes, reason, status。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    url = f"{POINTS}/{batch['items'][0]['id']}:write"
    collect_fakes.bus.replies[ACTION_WRITE] = {
        "status": "error",
        "reason": reason,
    }
    refused = await app_client.post(url, json={"value": 1}, headers=WRITE_KEY)
    assert refused.status_code == status
    collect_fakes.bus.replies[ACTION_WRITE] = {"status": "ok", "data": {}}
    resumed = await app_client.post(url, json={"value": 1}, headers=WRITE_KEY)
    assert resumed.status_code == 200
    assert len(collect_fakes.bus.envelopes_of(ACTION_WRITE)) == 2


async def test_opcua_discovery_before_source_exists_calls_the_collector(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证创建数据源前发现服务端证书会向采集侧发起请求。

    Args: app_client, collect_fakes。
    """
    endpoint = "opc.tcp://aveva:48031/"
    certificate = {
        "sha256": "a" * 64,
        "certificate_der": "dGVzdA==",
        "application_uri": "urn:test:aveva",
    }
    collect_fakes.bus.replies[ACTION_DISCOVER_CERTIFICATE] = {
        "status": "ok",
        "data": certificate,
    }
    response = await app_client.post(
        f"{SOURCES}:discover-certificate", json={"endpoint": endpoint}
    )
    assert response.status_code == 200
    assert payload(response) == certificate
    [sent] = collect_fakes.bus.envelopes_of(ACTION_DISCOVER_CERTIFICATE)
    assert "source_id" not in sent
    assert sent["certificate_discovery"] == {"endpoint": endpoint}


async def test_opcua_discovery_rejects_credentials_before_contacting_collector(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证证书发现端点包含凭据时在下发前即被拒绝。

    Args: app_client, collect_fakes。
    """
    response = await app_client.post(
        f"{SOURCES}:discover-certificate",
        json={"endpoint": "opc.tcp://operator:password@aveva:48031/"},
    )
    assert response.status_code == 400
    assert collect_fakes.bus.envelopes_of(ACTION_DISCOVER_CERTIFICATE) == []


@pytest.mark.parametrize(
    ("reply", "expected_status"),
    [
        ({"status": "error", "reason": "unknown_action"}, 503),
        ({"status": "error", "reason": "certificate_discovery_failed"}, 502),
        ({"status": "ok", "data": {"sha256": "bad"}}, 502),
    ],
)
async def test_opcua_discovery_reports_collector_failures(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    reply: dict[str, Any],
    expected_status: int,
) -> None:
    """验证证书发现失败响应按约定映射为错误状态码。

    Args: app_client, collect_fakes, reply, expected_status。
    """
    collect_fakes.bus.replies[ACTION_DISCOVER_CERTIFICATE] = reply
    response = await app_client.post(
        f"{SOURCES}:discover-certificate",
        json={"endpoint": "opc.tcp://aveva:48031/"},
    )
    assert response.status_code == expected_status
