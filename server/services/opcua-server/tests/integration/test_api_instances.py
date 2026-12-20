"""验证实例管理接口的幂等性、待重启语义、端口池与探活契约。"""

import contextlib
from collections.abc import AsyncIterator, Callable
from typing import Any

import httpx
import pytest

from opcua_server.apps.instance.deps import (
    PERM_MANAGE,
    PERM_OPERATE,
    PERM_VIEW,
)
from opcua_server.apps.instance.runtime.instance import RunningInstance
from opcua_server.apps.instance.runtime.pki import fingerprint_of
from opcua_server.settings import API_PREFIX, Settings

pytestmark = pytest.mark.requires_postgres

INSTANCES = f"{API_PREFIX}/instances"  # 实例管理接口路径
OK = 200  # 成功状态码
CREATED = 201  # 创建成功状态码
NO_CONTENT = 204  # 无内容响应状态码
BAD_REQUEST = 400  # 参数错误状态码
NOT_FOUND = 404  # 资源不存在状态码
CONFLICT = 409  # 资源冲突状态码

Headers = Callable[..., dict[str, str]]


def _payload(name: str, **overrides: object) -> dict[str, object]:
    """构造创建实例的请求体。Args: name, overrides。"""
    body: dict[str, object] = {
        "name": name,
        "namespace_uri": f"urn:test:{name}",
        "security_policies": ["NoSecurity"],
    }
    body.update(overrides)
    return body


async def _create(
    client: httpx.AsyncClient, headers: Headers, name: str, **overrides: object
) -> dict[str, object]:
    """调用接口创建测试实例并返回响应数据。

    Args: client, headers, name, overrides。
    """
    response = await client.post(
        INSTANCES,
        json=_payload(name, **overrides),
        headers=headers(PERM_MANAGE),
    )
    assert response.status_code == CREATED
    return response.json()["data"]


@pytest.mark.usefixtures("clean_tables")
async def test_created_instance_is_not_running(
    client: httpx.AsyncClient, sign_headers: Headers, settings: Settings
) -> None:
    """验证新建实例初始处于停止状态且端口来自配置池。

    Args: client, sign_headers, settings。
    """
    data = await _create(client, sign_headers, "fresh")
    assert data["is_running"] is False
    assert data["desired_state"] == "stopped"
    assert int(str(data["port"])) in settings.ports()


@pytest.mark.usefixtures("clean_tables")
async def test_duplicate_name_is_rejected(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证同名实例创建请求返回冲突错误。Args: client, sign_headers。"""
    await _create(client, sign_headers, "dup")
    response = await client.post(
        INSTANCES, json=_payload("dup"), headers=sign_headers(PERM_MANAGE)
    )
    assert response.status_code == CONFLICT


@pytest.mark.usefixtures("clean_tables")
async def test_a_stopped_instance_can_be_renamed(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证停止态实例重命名后立即生效且端点不变。Args: client, sign_headers。"""
    data = await _create(client, sign_headers, "station")
    path = f"{INSTANCES}/{data['id']}"
    response = await client.put(
        path, json={"name": " new-station "}, headers=sign_headers(PERM_MANAGE)
    )
    assert response.status_code == OK, response.text
    assert response.json()["data"]["has_pending_restart"] is False
    detail = await client.get(path, headers=sign_headers(PERM_VIEW))
    assert detail.json()["data"]["name"] == "new-station"
    assert detail.json()["data"]["endpoint_url"] == data["endpoint_url"]


@pytest.mark.usefixtures("clean_tables")
async def test_renaming_to_an_existing_instance_name_is_rejected(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证重命名为已存在实例名称时返回冲突错误。Args: client, sign_headers。"""
    await _create(client, sign_headers, "occupied")
    data = await _create(client, sign_headers, "station")
    path = f"{INSTANCES}/{data['id']}"
    response = await client.put(
        path, json={"name": "occupied"}, headers=sign_headers(PERM_MANAGE)
    )
    assert response.status_code == CONFLICT, response.text
    assert response.json()["code"] == 42102
    detail = await client.get(path, headers=sign_headers(PERM_VIEW))
    assert detail.json()["data"]["name"] == "station"


@pytest.mark.usefixtures("clean_tables")
@pytest.mark.parametrize(
    ("name", "error_code"),
    [
        (" ", "string_too_short"),
        ("x" * 65, "string_too_long"),
        ("station one", "string_pattern_mismatch"),
    ],
    ids=("blank", "too-long", "invalid-characters"),
)
async def test_renaming_validates_the_instance_name(
    client: httpx.AsyncClient, sign_headers: Headers, name: str, error_code: str
) -> None:
    """验证重命名请求会校验实例名称合法性。

    Args: client, sign_headers, name, error_code。
    """
    data = await _create(client, sign_headers, "station")
    response = await client.put(
        f"{INSTANCES}/{data['id']}",
        json={"name": name},
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.status_code == BAD_REQUEST, response.text
    assert response.json()["details"][0]["code"] == error_code


@pytest.mark.usefixtures("clean_tables")
async def test_ports_do_not_repeat(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证不同实例分配到互不重复的端口。Args: client, sign_headers。"""
    first = await _create(client, sign_headers, "alpha")
    second = await _create(client, sign_headers, "beta")
    assert first["port"] != second["port"]


@pytest.mark.usefixtures("clean_tables")
async def test_idempotency_key_replays_the_first_result(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证相同幂等键重放时返回首次创建结果。Args: client, sign_headers。"""
    headers = sign_headers(PERM_MANAGE)
    headers["Idempotency-Key"] = "same-key"
    first = await client.post(INSTANCES, json=_payload("idem"), headers=headers)
    second = await client.post(
        INSTANCES, json=_payload("idem"), headers=headers
    )
    assert first.status_code == CREATED
    assert second.status_code == CREATED
    assert first.json()["data"]["id"] == second.json()["data"]["id"]

    listed = await client.get(INSTANCES, headers=sign_headers(PERM_VIEW))
    assert listed.json()["data"]["total"] == 1


@pytest.mark.usefixtures("clean_tables")
async def test_different_keys_create_different_instances(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证不同幂等键会分别创建独立实例。Args: client, sign_headers。"""
    for index, key in enumerate(("k1", "k2")):
        headers = sign_headers(PERM_MANAGE)
        headers["Idempotency-Key"] = key
        response = await client.post(
            INSTANCES, json=_payload(f"multi{index}"), headers=headers
        )
        assert response.status_code == CREATED
    listed = await client.get(INSTANCES, headers=sign_headers(PERM_VIEW))
    assert listed.json()["data"]["total"] == 2


@pytest.mark.usefixtures("clean_tables")
async def test_description_change_does_not_need_restart(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证仅修改描述不会触发待重启标记。Args: client, sign_headers。"""
    data = await _create(client, sign_headers, "desc")
    response = await client.put(
        f"{INSTANCES}/{data['id']}",
        json={"description": "换个说明"},
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.status_code == OK
    assert response.json()["data"]["has_pending_restart"] is False


@pytest.mark.usefixtures("clean_tables")
async def test_namespace_change_marks_pending_restart(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证运行中修改命名空间会标记待重启并在恢复原值后清除。

    Args: client, sign_headers。
    """
    data = await _create(client, sign_headers, "ns")
    await client.post(
        f"{INSTANCES}/{data['id']}:start", headers=sign_headers(PERM_OPERATE)
    )
    response = await client.put(
        f"{INSTANCES}/{data['id']}",
        json={"namespace_uri": "urn:test:changed"},
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.json()["data"]["has_pending_restart"] is True
    assert response.json()["data"]["pending_fields"] == ["namespace_uri"]

    restored = await client.put(
        f"{INSTANCES}/{data['id']}",
        json={"namespace_uri": data["namespace_uri"]},
        headers=sign_headers(PERM_MANAGE),
    )
    assert restored.status_code == OK
    assert restored.json()["data"]["pending_fields"] == []
    assert not restored.json()["data"]["has_pending_restart"]


@pytest.mark.usefixtures("clean_tables")
async def test_saving_the_same_value_is_not_a_change(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证提交与现值相同的配置不会标记待重启。Args: client, sign_headers。"""
    data = await _create(client, sign_headers, "same")
    response = await client.put(
        f"{INSTANCES}/{data['id']}",
        json={"namespace_uri": data["namespace_uri"]},
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.json()["data"]["has_pending_restart"] is False


@pytest.mark.usefixtures("clean_tables")
async def test_port_pool_reports_usage(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证端口池接口反映实例创建后的占用变化。Args: client, sign_headers。"""
    before = await client.get(
        f"{INSTANCES}/port-pool", headers=sign_headers(PERM_VIEW)
    )
    await _create(client, sign_headers, "pool")
    after = await client.get(
        f"{INSTANCES}/port-pool", headers=sign_headers(PERM_VIEW)
    )
    assert after.json()["data"]["used"] == before.json()["data"]["used"] + 1
    assert after.json()["data"]["available"] < before.json()["data"]["total"]


@pytest.mark.usefixtures("clean_tables")
async def test_missing_instance_returns_404(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证查询不存在的实例返回 404 及业务错误码。

    Args: client, sign_headers。
    """
    unknown = "3fa85f64-5717-4562-b3fc-2c963f66afa6"
    response = await client.get(
        f"{INSTANCES}/{unknown}", headers=sign_headers(PERM_VIEW)
    )
    assert response.status_code == NOT_FOUND
    assert response.json()["code"] == 42101


@pytest.mark.usefixtures("clean_tables")
async def test_delete_returns_204_and_frees_the_port(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证删除实例返回 204 并释放占用端口。Args: client, sign_headers。"""
    data = await _create(client, sign_headers, "gone")
    response = await client.delete(
        f"{INSTANCES}/{data['id']}", headers=sign_headers(PERM_MANAGE)
    )
    assert response.status_code == NO_CONTENT
    pool = await client.get(
        f"{INSTANCES}/port-pool", headers=sign_headers(PERM_VIEW)
    )
    assert pool.json()["data"]["used"] == 0


@pytest.mark.usefixtures("clean_tables")
async def test_start_reports_liveness_from_the_real_port(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证启停操作返回的运行状态反映真实端口监听结果。

    Args: client, sign_headers。
    """
    data = await _create(client, sign_headers, "live")
    started = await client.post(
        f"{INSTANCES}/{data['id']}:start", headers=sign_headers(PERM_OPERATE)
    )
    assert started.status_code == OK
    assert started.json()["data"]["is_running"] is True

    stopped = await client.post(
        f"{INSTANCES}/{data['id']}:stop", headers=sign_headers(PERM_OPERATE)
    )
    assert stopped.json()["data"]["is_running"] is False


@pytest.mark.usefixtures("clean_tables")
async def test_a_named_port_is_honoured(
    client: httpx.AsyncClient, sign_headers: Headers, settings: Settings
) -> None:
    """验证指定池内空闲端口时按请求分配。

    Args: client, sign_headers, settings。
    """
    wanted = settings.ports()[3]
    data = await _create(client, sign_headers, "picked", port=wanted)
    assert data["port"] == wanted


@pytest.mark.usefixtures("clean_tables")
async def test_a_port_outside_the_pool_is_rejected(
    client: httpx.AsyncClient, sign_headers: Headers, settings: Settings
) -> None:
    """验证指定池外端口时被拒绝。Args: client, sign_headers, settings。"""
    outside = settings.ports()[-1] + 1
    response = await client.post(
        INSTANCES,
        json=_payload("outside", port=outside),
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.status_code == CONFLICT
    assert str(outside) in response.json()["message"]


@pytest.mark.usefixtures("clean_tables")
async def test_a_taken_port_is_rejected(
    client: httpx.AsyncClient, sign_headers: Headers, settings: Settings
) -> None:
    """验证指定已被占用端口时返回冲突错误。

    Args: client, sign_headers, settings。
    """
    wanted = settings.ports()[2]
    await _create(client, sign_headers, "first", port=wanted)
    response = await client.post(
        INSTANCES,
        json=_payload("second", port=wanted),
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.status_code == CONFLICT


@pytest.mark.usefixtures("clean_tables")
async def test_port_pool_lists_the_free_ports(
    client: httpx.AsyncClient, sign_headers: Headers, settings: Settings
) -> None:
    """验证端口池接口返回当前可用的空闲端口列表。

    Args: client, sign_headers, settings。
    """
    taken = settings.ports()[0]
    await _create(client, sign_headers, "holder", port=taken)
    body = (
        await client.get(
            f"{INSTANCES}/port-pool", headers=sign_headers(PERM_VIEW)
        )
    ).json()["data"]
    assert taken not in body["free_ports"]
    assert set(body["free_ports"]) <= set(settings.ports())
    assert len(body["free_ports"]) == body["available"]


@pytest.mark.usefixtures("clean_tables")
async def test_a_stopped_instance_is_never_pending_restart(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证停止态实例修改配置后不标记待重启。Args: client, sign_headers。"""
    data = await _create(client, sign_headers, "idle")
    response = await client.put(
        f"{INSTANCES}/{data['id']}",
        json={"namespace_uri": "urn:test:idle-changed"},
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.json()["data"]["has_pending_restart"] is False


@pytest.mark.usefixtures("clean_tables")
async def test_starting_a_running_instance_keeps_it_pending(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证对运行中实例重复启动不清除待重启标记，重启后才清除。

    Args: client, sign_headers。
    """
    data = await _create(client, sign_headers, "again")
    start = f"{INSTANCES}/{data['id']}:start"
    await client.post(start, headers=sign_headers(PERM_OPERATE))
    await client.put(
        f"{INSTANCES}/{data['id']}",
        json={"namespace_uri": "urn:test:again-changed"},
        headers=sign_headers(PERM_MANAGE),
    )
    await client.post(start, headers=sign_headers(PERM_OPERATE))
    detail = await client.get(
        f"{INSTANCES}/{data['id']}", headers=sign_headers(PERM_VIEW)
    )
    assert detail.json()["data"]["has_pending_restart"] is True
    await client.post(
        f"{INSTANCES}/{data['id']}:restart", headers=sign_headers(PERM_OPERATE)
    )
    detail = await client.get(
        f"{INSTANCES}/{data['id']}", headers=sign_headers(PERM_VIEW)
    )
    assert detail.json()["data"]["has_pending_restart"] is False


@pytest.mark.usefixtures("clean_tables")
async def test_a_security_policy_change_is_listed_as_pending(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证运行中修改安全策略会在待重启字段中列出。

    Args: client, sign_headers。
    """
    data = await _create(client, sign_headers, "policy")
    await client.post(
        f"{INSTANCES}/{data['id']}:start", headers=sign_headers(PERM_OPERATE)
    )
    response = await client.put(
        f"{INSTANCES}/{data['id']}",
        json={"security_policies": ["Basic256Sha256_SignAndEncrypt"]},
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.json()["data"]["pending_fields"] == ["security_policies"]


@pytest.mark.usefixtures("clean_tables")
async def test_the_server_certificate_is_recorded_after_the_first_start(
    client: httpx.AsyncClient, sign_headers: Headers, settings: Settings
) -> None:
    """验证实例首次启动后在详情中返回服务器证书摘要信息。

    Args: client, sign_headers, settings。
    """
    data = await _create(client, sign_headers, "cert")
    await client.post(
        f"{INSTANCES}/{data['id']}:start", headers=sign_headers(PERM_OPERATE)
    )
    detail = await client.get(
        f"{INSTANCES}/{data['id']}", headers=sign_headers(PERM_VIEW)
    )
    certificate = detail.json()["data"]["certificate"]
    der = (settings.pki_dir / f"{data['id']}.der").read_bytes()
    assert certificate["fingerprint"] == fingerprint_of(der)
    assert certificate["subject"]
    assert certificate["expires_at"]


class _TrackingDatabase:
    """记录当前打开会话数量的数据库包装替身。"""

    def __init__(self, inner: Any) -> None:
        """初始化数据库包装替身。Args: inner。"""
        self.inner = inner
        self.open = 0

    @contextlib.asynccontextmanager
    async def session(self) -> AsyncIterator[Any]:
        """提供计数的异步数据库会话上下文。"""
        async with self.inner.session() as session:
            self.open += 1
            try:
                yield session
            finally:
                self.open -= 1


@pytest.mark.usefixtures("clean_tables")
async def test_listening_probes_run_outside_any_transaction(
    app: httpx.ASGITransport,
    client: httpx.AsyncClient,
    sign_headers: Headers,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证端口探活调用不在数据库事务内执行。

    Args: app, client, sign_headers, monkeypatch。
    """
    data = await _create(client, sign_headers, "probe")
    await client.post(
        f"{INSTANCES}/{data['id']}:start", headers=sign_headers(PERM_OPERATE)
    )
    service = app.app.state.container.instances
    tracking = _TrackingDatabase(service._database)
    monkeypatch.setattr(service, "_database", tracking)
    seen: list[int] = []
    original = RunningInstance.is_listening

    async def probe(self: RunningInstance, **kwargs: Any) -> bool:
        """记录探活时打开的数据库会话数并执行原始探测。Args: kwargs。"""
        seen.append(tracking.open)
        return await original(self, **kwargs)

    monkeypatch.setattr(RunningInstance, "is_listening", probe)
    await client.get(INSTANCES, headers=sign_headers(PERM_VIEW))
    await client.get(
        f"{INSTANCES}/{data['id']}", headers=sign_headers(PERM_VIEW)
    )
    await client.put(
        f"{INSTANCES}/{data['id']}",
        json={"description": "探活不进事务"},
        headers=sign_headers(PERM_MANAGE),
    )
    assert seen
    assert set(seen) == {0}
