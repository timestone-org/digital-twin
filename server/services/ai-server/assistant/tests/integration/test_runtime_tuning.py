"""助手管理权限、运行参数覆盖、超时固定与审计字段。"""

import re
from collections.abc import Callable

import httpx
import pytest

pytestmark = pytest.mark.requires_postgres
ROOT = "/api/v1/assistant/runtime-params"  # 运行参数接口根路径


async def test_management_required(
    db_client: httpx.AsyncClient, sign: Callable[..., dict[str, str]]
) -> None:
    """验证运行参数读取、覆盖、校验、重置与管理权限要求。

    Args: db_client, sign。
    """
    assert (await db_client.get(ROOT)).status_code == 403
    path = ROOT + "/assistant"
    headers = sign(("assistant:manage",))
    initial = await db_client.get(ROOT, headers=headers)
    assert initial.status_code == 200
    assert any(
        i["key"] == "model_context_tokens" for i in initial.json()["data"]
    )
    result = await db_client.put(
        path,
        headers=headers,
        json={
            "values": {
                "codex_reasoning_effort": "high",
                "model_context_tokens": 8192,
                "model_timeout_s": 300.0,
                "vision_timeout_s": 120.0,
            }
        },
    )
    assert result.status_code == 200
    rows = {i["key"]: i for i in result.json()["data"]}
    assert rows["model_context_tokens"]["value"] == 8192
    assert rows["codex_reasoning_effort"]["value"] == "high"
    assert rows["model_timeout_s"]["value"] == 300.0
    assert rows["vision_timeout_s"]["value"] == 120.0
    assert rows["vision_timeout_s"]["is_overridden"] is True
    assert rows["embedding_timeout_s"]["value"] == 0.0
    assert rows["embedding_timeout_s"]["is_overridden"] is False
    updated_at = rows["model_context_tokens"]["updated_at"]
    assert isinstance(updated_at, str)
    assert re.fullmatch(
        r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z", updated_at
    )
    assert "mcp_servers" not in rows

    bad = await db_client.put(
        path,
        headers=headers,
        json={"values": {"codex_reasoning_effort": "other"}},
    )
    assert bad.status_code == 400
    assert bad.json()["details"]

    cleared = await db_client.post(path + ":reset", headers=headers)
    assert cleared.status_code == 200
    assert not any(row["is_overridden"] for row in cleared.json()["data"])
