"""OPC UA 推送参数管理、单项更新审计保留与默认值恢复。"""

import re
import uuid
from collections.abc import Callable

import httpx
import pytest

pytestmark = pytest.mark.requires_postgres
ROOT = "/api/v1/opcua/runtime-params"  # 运行参数接口路径


async def test_publish_overrides_require_manage_and_reject_invalid(
    client: httpx.AsyncClient, sign_headers: Callable[..., dict[str, str]]
) -> None:
    """验证修改推送参数需要管理权限且拒绝越界取值。

    Args: client, sign_headers。
    """
    viewer = sign_headers("opcua:view")
    manager = sign_headers("opcua:manage")
    path = ROOT + "/opcua"

    assert (await client.get(ROOT, headers=viewer)).status_code == 200
    assert (
        await client.put(
            path, headers=viewer, json={"values": {"publish_window_ms": 1700}}
        )
    ).status_code == 403

    bad = await client.put(
        path, headers=manager, json={"values": {"publish_max_nodes": 501}}
    )
    assert bad.status_code == 400
    assert bad.json()["details"][0]["field"] == "values.publish_max_nodes"


async def test_publish_overrides_preserve_per_key_metadata(
    client: httpx.AsyncClient, sign_headers: Callable[..., dict[str, str]]
) -> None:
    """验证单项更新推送参数保留其他参数元数据且支持重置默认值。

    Args: client, sign_headers。
    """
    user_a, user_b = uuid.uuid4(), uuid.uuid4()
    manager_a = sign_headers("opcua:view", "opcua:manage", user_id=user_a)
    manager_b = sign_headers("opcua:view", "opcua:manage", user_id=user_b)
    path = ROOT + "/opcua"
    initial = {
        row["key"]: row
        for row in (await client.get(ROOT, headers=manager_a)).json()["data"]
    }
    try:
        first = await client.put(
            path,
            headers=manager_a,
            json={"values": {"publish_window_ms": 1700}},
        )
        assert first.status_code == 200
        win_first = {r["key"]: r for r in first.json()["data"]}[
            "publish_window_ms"
        ]
        assert win_first["value"] == 1700
        assert win_first["previous_value"] == (
            initial["publish_window_ms"]["default_value"]
        )
        assert win_first["updated_by"] == str(user_a)
        assert re.fullmatch(
            r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z",
            win_first["updated_at"],
        )

        second = await client.put(
            path, headers=manager_b, json={"values": {"publish_max_nodes": 200}}
        )
        assert second.status_code == 200
        second_rows = {r["key"]: r for r in second.json()["data"]}
        assert second_rows["publish_window_ms"] == win_first
        assert second_rows["publish_max_nodes"]["value"] == 200
        assert second_rows["publish_max_nodes"]["updated_by"] == str(user_b)
    finally:
        reset = await client.post(path + ":reset", headers=manager_a)
        assert reset.status_code == 200
        reset_rows = {r["key"]: r for r in reset.json()["data"]}
        assert (
            reset_rows["publish_window_ms"]["value"]
            == initial["publish_window_ms"]["default_value"]
        )
        assert not reset_rows["publish_window_ms"]["is_overridden"]
