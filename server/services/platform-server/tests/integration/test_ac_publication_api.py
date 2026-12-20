"""验证空调模型发布点位绑定的读写、校验与权限契约。"""

import uuid
from typing import Any, Protocol

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from integration.ac_model_helpers import (
    MISSING_ID,
    PREFIX,
    TRAIN_PERMISSIONS,
    SignHeaders,
    create_model,
    seed_room,
)
from platform_server.apps.hvac.catalog import AC_VIEW
from platform_server.apps.hvac.services.ac_publication_service import due_models
from platform_server.opcua import OpcuaCallFailed


class FakeNodes(Protocol):
    """定义测试用节点写入替身协议。"""

    failure: Exception | None

    def add(
        self,
        instance_id: uuid.UUID,
        node_id: uuid.UUID,
        *,
        data_type: str,
        is_writable: bool = True,
    ) -> None:
        """注册可校验的测试节点元数据。

        Args: instance_id, node_id, data_type, is_writable。
        """
        ...


pytestmark = pytest.mark.requires_postgres

OK = 200  # 成功响应状态码
NO_CONTENT = 204  # 无内容响应状态码
FORBIDDEN = 403  # 禁止访问状态码
NOT_FOUND = 404  # 未找到状态码
CONFLICT = 409  # 冲突状态码
UNPROCESSABLE = 422  # 校验失败状态码
SERVICE_UNAVAILABLE = 503  # 依赖不可用状态码

# 测试用 OPC UA 实例编号
INSTANCE = uuid.UUID("0192f0c0-1111-7000-8000-000000000001")


def _path(model_id: str) -> str:
    """构造模型发布配置接口路径。Args: model_id。"""
    return f"{PREFIX}/ac-models/{model_id}/publication"


async def _seeded_model(
    client: httpx.AsyncClient, session: AsyncSession, sign: SignHeaders
) -> tuple[dict[str, Any], list[str]]:
    """创建包含两个服务组合的测试模型并返回组合键列表。

    Args: client, session, sign。
    """
    seeded = await seed_room(session)
    model = await create_model(
        client,
        sign(TRAIN_PERMISSIONS),
        seeded,
    )
    keys = ["+".join(sorted(seeded.serials)), seeded.serials[0]]
    return model, sorted(keys)


def _body(**over: Any) -> dict[str, Any]:
    """构造发布配置请求体并应用覆盖字段。Args: over。"""
    body: dict[str, Any] = {
        "opcua_instance_id": str(INSTANCE),
        "set_bindings": [],
        "is_enabled": False,
    }
    body.update(over)
    return body


async def test_reading_an_unconfigured_model_says_so(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证查询未配置发布的模型返回 404。Args: app_client, db_session, sign。"""
    model, _ = await _seeded_model(app_client, db_session, sign)
    response = await app_client.get(_path(model["id"]), headers=sign([AC_VIEW]))
    assert response.status_code == NOT_FOUND


async def test_saving_binds_every_point_and_reports_full_binding(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
) -> None:
    """验证绑定全部推荐与组合点位后报告已绑齐。

    Args: app_client, db_session, sign, node_writer。
    """
    model, keys = await _seeded_model(app_client, db_session, sign)
    region, first, second = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    node_writer.add(INSTANCE, region, data_type="string")
    node_writer.add(INSTANCE, first, data_type="double")
    node_writer.add(INSTANCE, second, data_type="float")
    response = await app_client.put(
        _path(model["id"]),
        json=_body(
            recommendation_node_id=str(region),
            set_bindings=[
                {"set_key": keys[0], "node_id": str(first)},
                {"set_key": keys[1], "node_id": str(second)},
            ],
            is_enabled=True,
        ),
        headers=sign(TRAIN_PERMISSIONS),
    )
    assert response.status_code == OK, response.text
    data = response.json()["data"]
    assert data["is_fully_bound"] is True
    assert data["unbound_set_keys"] == []
    assert [item["set_key"] for item in data["set_bindings"]] == keys
    assert data["recommendation_identifier"] == f"N-{region.hex[:8]}"


async def test_a_partly_bound_model_lists_what_is_missing(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
) -> None:
    """验证部分绑定时列出缺失的服务组合键。

    Args: app_client, db_session, sign, node_writer。
    """
    model, keys = await _seeded_model(app_client, db_session, sign)
    region, first = uuid.uuid4(), uuid.uuid4()
    node_writer.add(INSTANCE, region, data_type="string")
    node_writer.add(INSTANCE, first, data_type="double")
    response = await app_client.put(
        _path(model["id"]),
        json=_body(
            recommendation_node_id=str(region),
            set_bindings=[{"set_key": keys[0], "node_id": str(first)}],
        ),
        headers=sign(TRAIN_PERMISSIONS),
    )
    assert response.status_code == OK, response.text
    data = response.json()["data"]
    assert data["is_fully_bound"] is False
    assert data["unbound_set_keys"] == [keys[1]]


async def test_a_model_without_the_region_point_is_not_fully_bound(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
) -> None:
    """验证缺少推荐点位时不算绑齐。

    Args: app_client, db_session, sign, node_writer。
    """
    model, keys = await _seeded_model(app_client, db_session, sign)
    nodes = [uuid.uuid4(), uuid.uuid4()]
    for node in nodes:
        node_writer.add(INSTANCE, node, data_type="double")
    response = await app_client.put(
        _path(model["id"]),
        json=_body(
            set_bindings=[
                {"set_key": key, "node_id": str(node)}
                for key, node in zip(keys, nodes, strict=True)
            ]
        ),
        headers=sign(TRAIN_PERMISSIONS),
    )
    assert response.status_code == OK, response.text
    assert response.json()["data"]["is_fully_bound"] is False


async def test_saving_rejects_a_wrong_data_type_on_the_region_point(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
) -> None:
    """验证推荐点位数据类型错误时拒绝保存。

    Args: app_client, db_session, sign, node_writer。
    """
    model, _ = await _seeded_model(app_client, db_session, sign)
    region = uuid.uuid4()
    node_writer.add(INSTANCE, region, data_type="double")
    response = await app_client.put(
        _path(model["id"]),
        json=_body(recommendation_node_id=str(region)),
        headers=sign(TRAIN_PERMISSIONS),
    )
    assert response.status_code == UNPROCESSABLE, response.text
    assert "string" in response.json()["message"]


async def test_saving_rejects_a_wrong_data_type_on_a_set_point(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
) -> None:
    """验证组合点位数据类型错误时拒绝保存。

    Args: app_client, db_session, sign, node_writer。
    """
    model, keys = await _seeded_model(app_client, db_session, sign)
    node = uuid.uuid4()
    node_writer.add(INSTANCE, node, data_type="int32")
    response = await app_client.put(
        _path(model["id"]),
        json=_body(set_bindings=[{"set_key": keys[0], "node_id": str(node)}]),
        headers=sign(TRAIN_PERMISSIONS),
    )
    assert response.status_code == UNPROCESSABLE, response.text


async def test_saving_rejects_a_node_that_is_not_writable(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
) -> None:
    """验证不可写节点在保存时被拒绝。

    Args: app_client, db_session, sign, node_writer。
    """
    model, _ = await _seeded_model(app_client, db_session, sign)
    region = uuid.uuid4()
    node_writer.add(INSTANCE, region, data_type="string", is_writable=False)
    response = await app_client.put(
        _path(model["id"]),
        json=_body(recommendation_node_id=str(region)),
        headers=sign(TRAIN_PERMISSIONS),
    )
    assert response.status_code == UNPROCESSABLE, response.text


async def test_saving_rejects_a_node_that_no_longer_exists(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证不存在的节点在保存时被拒绝。Args: app_client, db_session, sign。"""
    model, _ = await _seeded_model(app_client, db_session, sign)
    response = await app_client.put(
        _path(model["id"]),
        json=_body(recommendation_node_id=str(uuid.uuid4())),
        headers=sign(TRAIN_PERMISSIONS),
    )
    assert response.status_code == UNPROCESSABLE, response.text


async def test_saving_rejects_a_set_that_is_not_a_serving_set(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
) -> None:
    """验证非服务组合的绑定键被拒绝。

    Args: app_client, db_session, sign, node_writer。
    """
    model, _ = await _seeded_model(app_client, db_session, sign)
    node = uuid.uuid4()
    node_writer.add(INSTANCE, node, data_type="double")
    response = await app_client.put(
        _path(model["id"]),
        json=_body(set_bindings=[{"set_key": "K99+K98", "node_id": str(node)}]),
        headers=sign(TRAIN_PERMISSIONS),
    )
    assert response.status_code == UNPROCESSABLE, response.text


async def test_saving_rejects_the_same_point_twice_in_one_payload(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
) -> None:
    """验证同一请求内重复绑定相同点位被拒绝。

    Args: app_client, db_session, sign, node_writer。
    """
    model, keys = await _seeded_model(app_client, db_session, sign)
    node = uuid.uuid4()
    node_writer.add(INSTANCE, node, data_type="double")
    response = await app_client.put(
        _path(model["id"]),
        json=_body(
            set_bindings=[
                {"set_key": keys[0], "node_id": str(node)},
                {"set_key": keys[1], "node_id": str(node)},
            ]
        ),
        headers=sign(TRAIN_PERMISSIONS),
    )
    assert response.status_code == UNPROCESSABLE, response.text


async def test_saving_rejects_a_point_another_model_already_writes(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
) -> None:
    """验证已被其他模型占用的点位被拒绝。

    Args: app_client, db_session, sign, node_writer。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    first = await create_model(app_client, manager, seeded, name="模型甲")
    second = await create_model(app_client, manager, seeded, name="模型乙")
    region = uuid.uuid4()
    node_writer.add(INSTANCE, region, data_type="string")
    taken = _body(recommendation_node_id=str(region))
    assert (
        await app_client.put(_path(first["id"]), json=taken, headers=manager)
    ).status_code == OK
    clash = await app_client.put(
        _path(second["id"]), json=taken, headers=manager
    )
    assert clash.status_code == CONFLICT, clash.text


async def test_saving_fails_loudly_when_opcua_is_unreachable(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
) -> None:
    """验证 OPC UA 不可达时拒绝保存并返回 503。

    Args: app_client, db_session, sign, node_writer。
    """
    model, _ = await _seeded_model(app_client, db_session, sign)
    node_writer.failure = OpcuaCallFailed("opcua-server 不可达")
    response = await app_client.put(
        _path(model["id"]),
        json=_body(recommendation_node_id=str(uuid.uuid4())),
        headers=sign(TRAIN_PERMISSIONS),
    )
    assert response.status_code == SERVICE_UNAVAILABLE, response.text


async def test_switching_instance_replaces_every_binding(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
) -> None:
    """验证切换实例时替换原有全部点位绑定。

    Args: app_client, db_session, sign, node_writer。
    """
    model, keys = await _seeded_model(app_client, db_session, sign)
    other = uuid.UUID("0192f0c0-2222-7000-8000-000000000002")
    old_node, new_node = uuid.uuid4(), uuid.uuid4()
    node_writer.add(INSTANCE, old_node, data_type="double")
    node_writer.add(other, new_node, data_type="double")
    manager = sign(TRAIN_PERMISSIONS)
    await app_client.put(
        _path(model["id"]),
        json=_body(
            set_bindings=[{"set_key": keys[0], "node_id": str(old_node)}]
        ),
        headers=manager,
    )
    moved = await app_client.put(
        _path(model["id"]),
        json=_body(
            opcua_instance_id=str(other),
            set_bindings=[{"set_key": keys[0], "node_id": str(new_node)}],
        ),
        headers=manager,
    )
    assert moved.status_code == OK, moved.text
    data = moved.json()["data"]
    assert data["opcua_instance_id"] == str(other)
    assert [item["node_id"] for item in data["set_bindings"]] == [str(new_node)]


async def test_a_binding_whose_set_left_the_model_is_kept_but_flagged(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
) -> None:
    """验证移出服务组合的绑定予以保留并标记失活。

    Args: app_client, db_session, sign, node_writer。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    model = await create_model(app_client, manager, seeded)
    both = "+".join(sorted(seeded.serials))
    node = uuid.uuid4()
    node_writer.add(INSTANCE, node, data_type="double")
    await app_client.put(
        _path(model["id"]),
        json=_body(set_bindings=[{"set_key": both, "node_id": str(node)}]),
        headers=manager,
    )
    narrowed = await app_client.patch(
        f"{PREFIX}/ac-models/{model['id']}",
        json={"serving_sets": [[seeded.serials[0]]]},
        headers=manager,
    )
    assert narrowed.status_code == OK, narrowed.text
    view = await app_client.get(_path(model["id"]), headers=sign([AC_VIEW]))
    data = view.json()["data"]
    assert [item["is_serving"] for item in data["set_bindings"]] == [False]
    assert data["unbound_set_keys"] == [seeded.serials[0]]
    assert data["is_fully_bound"] is False


async def test_delete_is_idempotent(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
) -> None:
    """验证重复删除发布配置保持幂等。

    Args: app_client, db_session, sign, node_writer。
    """
    model, _ = await _seeded_model(app_client, db_session, sign)
    region = uuid.uuid4()
    node_writer.add(INSTANCE, region, data_type="string")
    manager = sign(TRAIN_PERMISSIONS)
    await app_client.put(
        _path(model["id"]),
        json=_body(recommendation_node_id=str(region)),
        headers=manager,
    )
    first = await app_client.delete(_path(model["id"]), headers=manager)
    second = await app_client.delete(_path(model["id"]), headers=manager)
    assert first.status_code == NO_CONTENT
    assert second.status_code == NO_CONTENT


async def test_deleting_the_model_takes_the_publication_with_it(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
) -> None:
    """验证删除模型时一并清理发布配置并释放点位。

    Args: app_client, db_session, sign, node_writer。
    """
    model, keys = await _seeded_model(app_client, db_session, sign)
    node = uuid.uuid4()
    node_writer.add(INSTANCE, node, data_type="double")
    manager = sign(TRAIN_PERMISSIONS)
    await app_client.put(
        _path(model["id"]),
        json=_body(set_bindings=[{"set_key": keys[0], "node_id": str(node)}]),
        headers=manager,
    )
    removed = await app_client.delete(
        f"{PREFIX}/ac-models/{model['id']}", headers=manager
    )
    assert removed.status_code == NO_CONTENT, removed.text
    seeded = await seed_room(db_session)
    other = await create_model(app_client, manager, seeded, name="接班模型")
    reused = await app_client.put(
        _path(other["id"]),
        json=_body(
            set_bindings=[
                {
                    "set_key": "+".join(sorted(seeded.serials)),
                    "node_id": str(node),
                }
            ]
        ),
        headers=manager,
    )
    assert reused.status_code == OK, reused.text


async def test_reading_requires_view_and_saving_requires_manage(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证保存发布配置需要管理权限而非仅查看权限。

    Args: app_client, db_session, sign。
    """
    model, _ = await _seeded_model(app_client, db_session, sign)
    denied = await app_client.put(
        _path(model["id"]), json=_body(), headers=sign([AC_VIEW])
    )
    assert denied.status_code == FORBIDDEN


async def test_an_unknown_model_is_not_found(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证查询不存在模型的发布配置返回 404。Args: app_client, sign。"""
    response = await app_client.get(_path(MISSING_ID), headers=sign([AC_VIEW]))
    assert response.status_code == NOT_FOUND


async def test_shutdown_only_binding_survives_a_legacy_save(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
) -> None:
    """验证仅停机点位绑定在旧格式保存时保留并支持显式清空。

    Args: app_client, db_session, sign, node_writer。
    """
    model = await create_model(
        app_client,
        sign(),
        await seed_room(db_session),
        prediction_mode="shutdown",
        serving_sets=[],
    )
    node = uuid.uuid4()
    node_writer.add(INSTANCE, node, data_type="double")
    headers = sign(TRAIN_PERMISSIONS)
    path = _path(model["id"])
    for payload in (
        _body(shutdown_loss_node_id=str(node), is_enabled=True),
        _body(is_enabled=True),
    ):
        response = await app_client.put(path, json=payload, headers=headers)
        assert response.status_code == OK, response.text
        saved = response.json()["data"]
        assert saved["is_fully_bound"]
        assert saved["shutdown_loss_node_id"] == str(node)
        assert saved["set_bindings"] == []
        assert saved["unbound_set_keys"] == []
    due = await due_models(db_session)
    assert uuid.UUID(model["id"]) in due.ready
    published = await app_client.post(f"{path}:publish", headers=headers)
    assert published.status_code == OK, published.text
    (item,) = published.json()["data"]["items"]
    assert (item["kind"], item["set_key"], item["value"]) == (
        "shutdown_loss",
        None,
        -1,
    )
    removed = await app_client.put(
        path, json=_body(shutdown_loss_node_id=None), headers=headers
    )
    assert removed.json()["data"]["shutdown_loss_node_id"] is None
    assert not removed.json()["data"]["is_fully_bound"]


async def test_shutdown_node_shares_numeric_node_ownership(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
) -> None:
    """验证停机点位与组合点位互斥并在换实例时清空。

    Args: app_client, db_session, sign, node_writer。
    """
    first = await create_model(
        app_client,
        sign(),
        await seed_room(db_session),
        prediction_mode="shutdown",
        serving_sets=[],
    )
    second, keys = await _seeded_model(app_client, db_session, sign)
    node = uuid.uuid4()
    path, headers = _path(first["id"]), sign(TRAIN_PERMISSIONS)
    node_writer.add(INSTANCE, node, data_type="string")
    payload = _body(shutdown_loss_node_id=str(node), is_enabled=True)
    wrong_type = await app_client.put(path, json=payload, headers=headers)
    assert wrong_type.status_code == UNPROCESSABLE
    node_writer.add(INSTANCE, node, data_type="float")
    saved = await app_client.put(path, json=payload, headers=headers)
    assert saved.status_code == OK
    from_key = _body(set_bindings=[{"set_key": keys[0], "node_id": str(node)}])
    clash = await app_client.put(
        _path(second["id"]), json=from_key, headers=headers
    )
    assert clash.status_code == CONFLICT
    changed = await app_client.put(
        path, json=_body(opcua_instance_id=str(uuid.uuid4())), headers=headers
    )
    assert changed.status_code == OK
    assert changed.json()["data"]["shutdown_loss_node_id"] is None
