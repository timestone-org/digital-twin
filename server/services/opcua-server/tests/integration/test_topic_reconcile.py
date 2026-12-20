"""验证实例与实时推送中心之间的主题缺失补登与孤儿注销对账契约。"""

import uuid

import httpx
import pytest

from opcua_server.apps.instance.deps import PERM_MANAGE
from opcua_server.apps.instance.services.realtime import topic_of
from opcua_server.apps.instance.services.topic_reconcile import TopicReconciler
from opcua_server.container import Container

pytestmark = [
    pytest.mark.requires_postgres,
    pytest.mark.usefixtures("clean_tables"),
]

INSTANCES = "/api/v1/opcua/instances"  # 实例接口根路径


@pytest.fixture
def container(app: httpx.ASGITransport) -> Container:
    """从测试应用获取已装配的组合根容器。Args: app。"""
    built = app.app.state.container  # type: ignore[union-attr]  # 就是 FastAPI
    assert isinstance(built, Container)
    return built


class FakeRealtime:
    """记录主题对账动作的实时推送中心替身。"""

    def __init__(self, *, listed: list[str] | None = None) -> None:
        """初始化已有主题列表与操作记录。Args: listed。"""
        self.listed = listed or []
        self.declared: list[uuid.UUID] = []
        self.revoked: list[str] = []

    async def topics(self) -> list[str]:
        """返回预设的已登记主题列表。"""
        return self.listed

    async def declare(self, instance_id: uuid.UUID) -> bool:
        """记录补登实例主题的调用。Args: instance_id。"""
        self.declared.append(instance_id)
        return True

    async def revoke_topic(self, topic: str) -> bool:
        """记录注销孤儿主题的调用。Args: topic。"""
        self.revoked.append(topic)
        return True


def _reconciler(
    container: Container, realtime: FakeRealtime
) -> TopicReconciler:
    """构造绑定指定容器数据库与替身的主题对账器。Args: container, realtime。"""
    return TopicReconciler(
        database=container.database,
        realtime=realtime,  # type: ignore[arg-type]  # 结构相同的假件
    )


async def _create(client: httpx.AsyncClient, headers: object, name: str) -> str:
    """通过管理接口创建测试实例并返回标识。Args: client, headers, name。"""
    response = await client.post(
        INSTANCES,
        json={
            "name": name,
            "endpoint_path": f"/{name}",
            "namespace_uri": f"urn:test:{name}",
            "security_policies": ["NoSecurity"],
        },
        headers=headers(PERM_MANAGE),  # type: ignore[operator]  # fixture 是工厂
    )
    assert response.status_code == 201, response.text
    return str(response.json()["data"]["id"])


async def test_a_missing_topic_is_declared_again(
    client: httpx.AsyncClient,
    sign_headers: object,
    container: Container,
) -> None:
    """验证缺失主题的实例会被重新登记。

    Args: client, sign_headers, container。
    """
    instance_id = await _create(client, sign_headers, "recon-missing")
    realtime = FakeRealtime(listed=[])
    declared, revoked = await _reconciler(container, realtime).reconcile()
    assert uuid.UUID(instance_id) in realtime.declared
    assert declared >= 1
    assert revoked == 0


async def test_an_orphan_topic_is_revoked(
    client: httpx.AsyncClient,
    sign_headers: object,
    container: Container,
) -> None:
    """验证无对应实例的孤儿主题会被注销。

    Args: client, sign_headers, container。
    """
    instance_id = await _create(client, sign_headers, "recon-orphan")
    orphan = topic_of(uuid.uuid4())
    realtime = FakeRealtime(listed=[topic_of(uuid.UUID(instance_id)), orphan])
    declared, revoked = await _reconciler(container, realtime).reconcile()
    assert realtime.revoked == [orphan]
    assert revoked == 1
    assert declared == 0


async def test_a_matching_pair_changes_nothing(
    client: httpx.AsyncClient,
    sign_headers: object,
    container: Container,
) -> None:
    """验证主题与实例完全一致时不触发变更。

    Args: client, sign_headers, container。
    """
    instance_id = await _create(client, sign_headers, "recon-aligned")
    realtime = FakeRealtime(listed=[topic_of(uuid.UUID(instance_id))])
    declared, revoked = await _reconciler(container, realtime).reconcile()
    assert (declared, revoked) == (0, 0)
    assert realtime.declared == []
    assert realtime.revoked == []
