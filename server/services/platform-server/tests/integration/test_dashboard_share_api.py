"""验证大屏发布、撤回、发布状态查询与匿名公开访问契约。"""

from typing import Any

import httpx
import pytest
from conftest import SignHeaders

from integration.dashboard_helpers import (
    DASHBOARDS_URL,
    NODES_URL,
    data_of,
    make_dashboard,
    make_node,
    make_project,
    node_body,
)
from platform_server.apps.dashboard.catalog import (
    DASHBOARD_EDIT,
    DASHBOARD_MANAGE,
    DASHBOARD_VIEW,
)
from platform_server.settings import API_PREFIX

pytestmark = pytest.mark.requires_postgres

PUBLIC_URL = f"{API_PREFIX}/public-dashboards"  # 公开大屏只读路由前缀
HTTP_OK = 200  # 请求成功状态码
HTTP_CREATED = 201  # 创建成功状态码
HTTP_FORBIDDEN = 403  # 权限不足状态码
HTTP_NOT_FOUND = 404  # 资源未找到状态码
CODE_DASHBOARD_NOT_FOUND = 41002  # 大屏不存在业务错误码
CODE_NOT_PUBLISHED = 41016  # 大屏未发布业务错误码
MISSING_ID = "00000000-0000-7000-8000-000000000000"  # 不存在的测试标识


def strip_identity(client: httpx.AsyncClient) -> None:
    """移除客户端请求头中的身份信息以模拟匿名访问。

    Args: client。
    """
    for name in list(client.headers):
        if name.lower().startswith("x-auth-"):
            del client.headers[name]


async def publish(
    client: httpx.AsyncClient,
    dashboard_id: str,
    headers: dict[str, str] | None = None,
) -> httpx.Response:
    """发起大屏发布请求。

    Args: client, dashboard_id, headers。
    """
    return await client.post(
        f"{DASHBOARDS_URL}/{dashboard_id}:publish", headers=headers
    )


async def unpublish(
    client: httpx.AsyncClient,
    dashboard_id: str,
    headers: dict[str, str] | None = None,
) -> httpx.Response:
    """发起大屏取消发布请求。

    Args: client, dashboard_id, headers。
    """
    return await client.post(
        f"{DASHBOARDS_URL}/{dashboard_id}:unpublish", headers=headers
    )


async def published_token(client: httpx.AsyncClient, dashboard_id: str) -> str:
    """发布指定大屏并返回生成的公开令牌。

    Args: client, dashboard_id。
    """
    response = await publish(client, dashboard_id)
    assert response.status_code == HTTP_OK
    token = data_of(response)["public_token"]
    assert isinstance(token, str)
    return token


async def make_blank(client: httpx.AsyncClient) -> str:
    """创建空白大屏并返回其标识。

    Args: client。
    """
    project_id = await make_project(client)
    dashboard = await make_dashboard(client, project_id=project_id)
    return str(dashboard["id"])


async def make_published(client: httpx.AsyncClient) -> tuple[str, str]:
    """创建并发布大屏，返回大屏标识与公开令牌。

    Args: client。
    """
    dashboard_id = await make_blank(client)
    return dashboard_id, await published_token(client, dashboard_id)


async def make_withdrawn(client: httpx.AsyncClient) -> tuple[str, str]:
    """创建、发布后撤回大屏，返回大屏标识与已失效令牌。

    Args: client。
    """
    dashboard_id, token = await make_published(client)
    assert (await unpublish(client, dashboard_id)).status_code == HTTP_OK
    return dashboard_id, token


async def make_twin_node(client: httpx.AsyncClient, dashboard_id: str) -> str:
    """创建支持绑定槽位的孪生视图节点并返回其标识。

    Args: client, dashboard_id。
    """
    node = await make_node(
        client,
        dashboard_id=dashboard_id,
        body=node_body(module_type="twin-view"),
    )
    return str(node["id"])


async def bind_static(client: httpx.AsyncClient, node_id: str) -> None:
    """为指定节点添加一条静态绑定。

    Args: client, node_id。
    """
    response = await client.post(
        f"{NODES_URL}/{node_id}/bindings",
        json={
            "field_key": "anchorValues[0].value",
            "source_kind": "static",
            "static_value_json": "运行中",
        },
    )
    assert response.status_code in {HTTP_OK, HTTP_CREATED}


def field_keys_of(payload: dict[str, Any]) -> list[str]:
    """提取公开载荷中所有节点的绑定槽位键列表。

    Args: payload。
    """
    return [
        binding["field_key"]
        for node in payload["nodes"]
        for binding in node["bindings"]
    ]


async def test_publishing_turns_the_dashboard_public(
    app_client: httpx.AsyncClient,
) -> None:
    """验证发布大屏后其公开状态为真且生成非空令牌。

    Args: app_client。
    """
    dashboard_id, token = await make_published(app_client)
    detail = await app_client.get(f"{DASHBOARDS_URL}/{dashboard_id}")
    assert data_of(detail)["is_public"] is True
    assert len(token) > 0


async def test_the_public_link_needs_no_credentials_at_all(
    app_client: httpx.AsyncClient,
) -> None:
    """验证匿名访客可通过公开令牌读取大屏内容。

    Args: app_client。
    """
    _, token = await make_published(app_client)
    strip_identity(app_client)
    response = await app_client.get(f"{PUBLIC_URL}/{token}")
    assert response.status_code == HTTP_OK
    assert data_of(response)["name"] == "主屏"


async def test_republishing_mints_a_new_token_and_kills_the_old_link(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重新发布生成新令牌并使旧公开链接立即失效。

    Args: app_client。
    """
    dashboard_id, first = await make_published(app_client)
    second = await published_token(app_client, dashboard_id)
    assert second != first
    stale = await app_client.get(f"{PUBLIC_URL}/{first}")
    assert stale.status_code == HTTP_NOT_FOUND
    assert stale.json()["code"] == CODE_NOT_PUBLISHED
    fresh = await app_client.get(f"{PUBLIC_URL}/{second}")
    assert fresh.status_code == HTTP_OK


async def test_unpublishing_closes_the_public_link(
    app_client: httpx.AsyncClient,
) -> None:
    """验证取消发布清空令牌并关闭公开访问链接。

    Args: app_client。
    """
    dashboard_id, token = await make_published(app_client)
    withdrawn = await unpublish(app_client, dashboard_id)
    assert withdrawn.status_code == HTTP_OK
    assert data_of(withdrawn)["is_public"] is False
    assert data_of(withdrawn)["public_token"] is None
    response = await app_client.get(f"{PUBLIC_URL}/{token}")
    assert response.status_code == HTTP_NOT_FOUND


async def test_a_withdrawn_link_is_indistinguishable_from_a_made_up_one(
    app_client: httpx.AsyncClient,
) -> None:
    """验证已撤回令牌与虚构令牌返回完全一致的未找到响应。

    Args: app_client。
    """
    _, token = await make_withdrawn(app_client)
    withdrawn = await app_client.get(f"{PUBLIC_URL}/{token}")
    invented = await app_client.get(f"{PUBLIC_URL}/never-issued-token")
    assert withdrawn.status_code == invented.status_code == HTTP_NOT_FOUND
    assert withdrawn.json()["code"] == invented.json()["code"]
    assert withdrawn.json()["message"] == invented.json()["message"]


async def test_unpublishing_twice_is_not_an_error(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重复取消发布保持幂等且返回成功。

    Args: app_client。
    """
    dashboard_id, _ = await make_withdrawn(app_client)
    again = await unpublish(app_client, dashboard_id)
    assert again.status_code == HTTP_OK
    assert data_of(again)["public_token"] is None


async def test_the_same_idempotency_key_replays_the_first_token(
    app_client: httpx.AsyncClient,
) -> None:
    """验证相同幂等键重试发布时复用首个公开令牌。

    Args: app_client。
    """
    dashboard_id = await make_blank(app_client)
    key = {"Idempotency-Key": "publish-once"}
    first = await publish(app_client, dashboard_id, key)
    second = await publish(app_client, dashboard_id, key)
    assert first.status_code == second.status_code == HTTP_OK
    assert data_of(first)["public_token"] == data_of(second)["public_token"]


async def test_publishing_a_missing_dashboard_is_a_plain_404(
    app_client: httpx.AsyncClient,
) -> None:
    """验证发布不存在的大屏返回未找到错误。

    Args: app_client。
    """
    response = await publish(app_client, MISSING_ID)
    assert response.status_code == HTTP_NOT_FOUND
    assert response.json()["code"] == CODE_DASHBOARD_NOT_FOUND


async def test_an_editor_cannot_publish_a_dashboard(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅具编辑权限的调用方无法发布大屏。

    Args: app_client, sign。
    """
    editor = sign([DASHBOARD_VIEW, DASHBOARD_EDIT])
    response = await publish(app_client, MISSING_ID, editor)
    assert response.status_code == HTTP_FORBIDDEN


async def test_an_editor_cannot_unpublish_a_dashboard(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅具编辑权限的调用方无法取消发布大屏。

    Args: app_client, sign。
    """
    editor = sign([DASHBOARD_VIEW, DASHBOARD_EDIT])
    response = await unpublish(app_client, MISSING_ID, editor)
    assert response.status_code == HTTP_FORBIDDEN


async def read_publication(
    client: httpx.AsyncClient,
    dashboard_id: str,
    headers: dict[str, str] | None = None,
) -> httpx.Response:
    """读取指定大屏当前的发布状态。

    Args: client, dashboard_id, headers。
    """
    return await client.get(
        f"{DASHBOARDS_URL}/{dashboard_id}/publication", headers=headers
    )


async def test_the_publication_read_hands_back_the_live_link(
    app_client: httpx.AsyncClient,
) -> None:
    """验证查询发布状态返回当前有效的公开令牌。

    Args: app_client。
    """
    dashboard_id, token = await make_published(app_client)
    response = await read_publication(app_client, dashboard_id)
    assert response.status_code == HTTP_OK
    assert data_of(response)["is_public"] is True
    assert data_of(response)["public_token"] == token


async def test_the_publication_read_follows_a_republish(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重新发布后查询发布状态同步返回新令牌。

    Args: app_client。
    """
    dashboard_id, first = await make_published(app_client)
    second = await published_token(app_client, dashboard_id)
    assert second != first
    payload = data_of(await read_publication(app_client, dashboard_id))
    assert payload["public_token"] == second


async def test_the_publication_read_of_a_withdrawn_screen_is_empty(
    app_client: httpx.AsyncClient,
) -> None:
    """验证已撤回大屏的发布状态为未公开且令牌为空。

    Args: app_client。
    """
    dashboard_id, _ = await make_withdrawn(app_client)
    payload = data_of(await read_publication(app_client, dashboard_id))
    assert payload["is_public"] is False
    assert payload["public_token"] is None


async def test_the_dashboard_detail_still_hides_the_public_token(
    app_client: httpx.AsyncClient,
) -> None:
    """验证大屏详情接口不暴露公开令牌字段。

    Args: app_client。
    """
    dashboard_id, _ = await make_published(app_client)
    detail = data_of(await app_client.get(f"{DASHBOARDS_URL}/{dashboard_id}"))
    assert "public_token" not in detail


async def test_an_editor_cannot_read_the_public_link(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅具编辑权限的调用方无法读取公开令牌。

    Args: app_client, sign。
    """
    dashboard_id, _ = await make_published(app_client)
    editor = sign([DASHBOARD_VIEW, DASHBOARD_EDIT])
    response = await read_publication(app_client, dashboard_id, editor)
    assert response.status_code == HTTP_FORBIDDEN


async def test_reading_the_publication_of_a_missing_dashboard_is_a_404(
    app_client: httpx.AsyncClient,
) -> None:
    """验证查询不存在大屏的发布状态时返回未找到错误。

    Args: app_client。
    """
    response = await read_publication(app_client, MISSING_ID)
    assert response.status_code == HTTP_NOT_FOUND
    assert response.json()["code"] == CODE_DASHBOARD_NOT_FOUND


async def test_publication_lists_distinct_draft_targets_without_issuing_tokens(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证发布状态仅列出有权限可见的未发布跳转目标。

    Args: app_client, sign。
    """
    source = await make_blank(app_client)
    project_id = await make_project(app_client, name="跨屏验收")
    draft = await make_dashboard(
        app_client, project_id=project_id, name="未发布总览"
    )
    public_id, public_token = await make_published(app_client)
    missing = await make_blank(app_client)
    removed = await app_client.delete(f"{DASHBOARDS_URL}/{missing}")
    assert removed.status_code == 204
    await set_mixed_navigate_rules(
        app_client,
        source_id=source,
        draft_id=draft["id"],
        public_id=public_id,
        missing_id=missing,
    )

    state = data_of(await read_publication(app_client, source))
    assert state["is_public"] is False
    assert state["public_token"] is None
    assert state["unpublished_targets"] == [
        {
            "dashboard_id": draft["id"],
            "name": draft["name"],
            "project_name": "跨屏验收",
        }
    ]
    assert missing not in str(state)
    assert public_token not in str(state)

    no_view = sign([DASHBOARD_MANAGE])
    limited = data_of(await read_publication(app_client, source, no_view))
    assert limited["unpublished_targets"] == []
    assert draft["id"] not in str(limited)

    await published_token(app_client, draft["id"])
    published = data_of(await read_publication(app_client, source))
    assert published["unpublished_targets"] == []
    assert (await unpublish(app_client, draft["id"])).status_code == HTTP_OK
    withdrawn = data_of(await read_publication(app_client, source))
    assert withdrawn["unpublished_targets"] == state["unpublished_targets"]


async def test_the_public_payload_carries_no_internal_fields(
    app_client: httpx.AsyncClient,
) -> None:
    """验证公开大屏载荷不包含内部标识与管理字段。

    Args: app_client。
    """
    _, token = await make_published(app_client)
    strip_identity(app_client)
    payload = data_of(await app_client.get(f"{PUBLIC_URL}/{token}"))
    leaked = {"id", "project_id", "created_at", "is_public", "public_token"}
    assert leaked & set(payload) == set()


async def test_the_public_payload_carries_the_node_tree(
    app_client: httpx.AsyncClient,
) -> None:
    """验证公开大屏载荷完整返回节点树与绑定信息。

    Args: app_client。
    """
    dashboard_id = await make_blank(app_client)
    await bind_static(
        app_client, await make_twin_node(app_client, dashboard_id)
    )
    token = await published_token(app_client, dashboard_id)
    strip_identity(app_client)
    payload = data_of(await app_client.get(f"{PUBLIC_URL}/{token}"))
    assert [item["module_type"] for item in payload["nodes"]] == ["twin-view"]
    assert field_keys_of(payload) == ["anchorValues[0].value"]


async def test_the_public_node_hides_its_owning_dashboard(
    app_client: httpx.AsyncClient,
) -> None:
    """验证公开载荷中的节点隐藏所属大屏标识并保留几何属性。

    Args: app_client。
    """
    dashboard_id = await make_blank(app_client)
    await make_node(app_client, dashboard_id=dashboard_id)
    token = await published_token(app_client, dashboard_id)
    strip_identity(app_client)
    payload = data_of(await app_client.get(f"{PUBLIC_URL}/{token}"))
    node = payload["nodes"][0]
    assert "dashboard_id" not in node
    assert (node["x"], node["y"], node["w"], node["h"]) == (0, 0, 1920, 96)


async def set_navigate_rule(
    client: httpx.AsyncClient, dashboard_id: str, target_id: str
) -> None:
    """为大屏配置单条跨屏跳转联动规则。

    Args: client, dashboard_id, target_id。
    """
    response = await client.patch(
        f"{DASHBOARDS_URL}/{dashboard_id}",
        json={
            "chrome_json": {
                "card": {"radius": 8},
                "interactions": [
                    {
                        "id": "r-1",
                        "source": {"nodeId": "n-1", "event": "click"},
                        "action": {"type": "navigate", "target": target_id},
                    }
                ],
            }
        },
    )
    assert response.status_code == HTTP_OK


async def set_mixed_navigate_rules(
    client: httpx.AsyncClient,
    *,
    source_id: str,
    draft_id: str,
    public_id: str,
    missing_id: str,
) -> None:
    """为大屏保存直跳与按值跳转的混合联动规则。

    Args: client, source_id, draft_id, public_id, missing_id。
    """
    node = await make_node(client, dashboard_id=source_id, body=node_body())
    source = {"nodeId": node["id"], "event": "click"}
    response = await client.patch(
        f"{DASHBOARDS_URL}/{source_id}",
        json={
            "chrome_json": {
                "interactions": [
                    {
                        "id": "direct",
                        "source": source,
                        "action": {"type": "navigate", "target": draft_id},
                    },
                    {
                        "id": "by-value",
                        "source": source,
                        "action": {
                            "type": "navigateByValue",
                            "routes": [
                                {"value": "draft", "target": draft_id},
                                {"value": "public", "target": public_id},
                                {"value": "missing", "target": missing_id},
                            ],
                        },
                    },
                ]
            }
        },
    )
    assert response.status_code == HTTP_OK


async def public_payload(
    client: httpx.AsyncClient, token: str
) -> dict[str, Any]:
    """匿名请求公开大屏并返回载荷数据。

    Args: client, token。
    """
    response = await client.get(f"{PUBLIC_URL}/{token}")
    assert response.status_code == HTTP_OK
    return data_of(response)


async def test_a_jump_target_comes_back_as_the_targets_public_token(
    app_client: httpx.AsyncClient,
) -> None:
    """验证公开载荷将已发布跳转目标改写为目标公开令牌。

    Args: app_client。
    """
    target_id, target_token = await make_published(app_client)
    source_id = await make_blank(app_client)
    await set_navigate_rule(app_client, source_id, target_id)
    source_token = await published_token(app_client, source_id)

    payload = await public_payload(app_client, source_token)

    rules = payload["chrome_json"]["interactions"]
    assert rules[0]["action"]["target"] == target_token
    assert target_id not in str(payload)


async def test_a_jump_to_an_unpublished_screen_is_not_offered_at_all(
    app_client: httpx.AsyncClient,
) -> None:
    """验证指向未发布大屏的跳转规则在公开载荷中被移除。

    Args: app_client。
    """
    target_id = await make_blank(app_client)
    source_id = await make_blank(app_client)
    await set_navigate_rule(app_client, source_id, target_id)
    source_token = await published_token(app_client, source_id)

    payload = await public_payload(app_client, source_token)

    assert "interactions" not in payload["chrome_json"]
    assert payload["chrome_json"] == {"card": {"radius": 8}}


async def test_withdrawing_the_target_closes_the_jump_immediately(
    app_client: httpx.AsyncClient,
) -> None:
    """验证目标大屏撤回发布后源屏公开载荷立即移除对应跳转。

    Args: app_client。
    """
    target_id, _target_token = await make_published(app_client)
    source_id = await make_blank(app_client)
    await set_navigate_rule(app_client, source_id, target_id)
    source_token = await published_token(app_client, source_id)
    assert (
        "interactions"
        in (await public_payload(app_client, source_token))["chrome_json"]
    )

    await unpublish(app_client, target_id)

    payload = await public_payload(app_client, source_token)
    assert "interactions" not in payload["chrome_json"]


async def test_republishing_the_target_hands_out_the_new_token(
    app_client: httpx.AsyncClient,
) -> None:
    """验证目标大屏重新发布后源屏公开载荷返回最新令牌。

    Args: app_client。
    """
    target_id, first_token = await make_published(app_client)
    source_id = await make_blank(app_client)
    await set_navigate_rule(app_client, source_id, target_id)
    source_token = await published_token(app_client, source_id)
    second_token = await published_token(app_client, target_id)

    payload = await public_payload(app_client, source_token)

    assert second_token != first_token
    assert payload["chrome_json"]["interactions"][0]["action"]["target"] == (
        second_token
    )
