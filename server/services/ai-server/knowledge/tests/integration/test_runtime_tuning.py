"""知识库参数覆盖、目录实时核验、向量表宽度检查与重置行为。"""

import re
from dataclasses import replace

import httpx
import pytest
from integration.conftest import DbStack

from knowledge_server.container import Container
from llmcore.catalog_client import CatalogCache, CatalogClient

pytestmark = pytest.mark.requires_postgres
ROOT = "/api/v1/knowledge/runtime-params"  # 运行参数接口前缀


def _catalog_payload(assigned_dimensions: int | None) -> dict[str, object]:
    """构造模型目录响应载荷。Args: assigned_dimensions。"""
    if assigned_dimensions is None:
        return {"data": {}}
    model = {
        "name": "emb-model",
        "kind": "embedding",
        "dimensions": assigned_dimensions,
    }
    provider = {
        "id": "embed-provider",
        "name": "Embed",
        "kind": "openai_compat",
        "base_url": "http://embed/v1",
        "api_key": "secret",
        "is_enabled": True,
        "models": [model],
    }
    assignment = {
        "purpose": "knowledge.embedding",
        "provider_id": "embed-provider",
        "model_name": "emb-model",
    }
    return {"data": {"providers": [provider], "assignments": [assignment]}}


def _set_catalog(
    stack: DbStack,
    *,
    assigned_dimensions: int | None = None,
    is_available: bool = True,
) -> None:
    """替换应用容器中的模型目录客户端。

    Args: stack, assigned_dimensions, is_available。
    """

    def handler(_request: httpx.Request) -> httpx.Response:
        """按预设状态返回模型目录响应。Args: _request。"""
        if not is_available:
            return httpx.Response(503, json={"message": "unavailable"})
        return httpx.Response(200, json=_catalog_payload(assigned_dimensions))

    source = CatalogClient(
        base_url="http://platform", service_key="test", timeout_s=1
    )
    source.use_transport(httpx.MockTransport(handler))
    container: Container = stack.app.state.container
    stack.app.state.container = replace(
        container, catalog=CatalogCache(source, ttl_s=10)
    )


async def test_override_and_reset_without_dimension_override(
    db_stack: DbStack,
) -> None:
    """验证未覆盖维数时可正常覆盖并重置其他参数。Args: db_stack。"""
    _set_catalog(db_stack, assigned_dimensions=2048)
    reply = await db_stack.client.get(ROOT)
    assert reply.status_code == 200
    items = {i["key"]: i for i in reply.json()["data"]}
    assert "embedding_api_key" not in items
    baseline = items["embedding_batch_size"]["value"]
    path = ROOT + "/knowledge"

    changed = await db_stack.client.put(
        path, json={"values": {"embedding_batch_size": baseline + 1}}
    )
    assert changed.status_code == 200
    item = next(
        i for i in changed.json()["data"] if i["key"] == "embedding_batch_size"
    )
    assert item["value"] == baseline + 1
    assert item["is_overridden"] is True
    assert re.fullmatch(
        r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z", item["updated_at"]
    )

    reset = await db_stack.client.post(path + ":reset")
    assert reset.status_code == 200
    assert not any(i["is_overridden"] for i in reset.json()["data"])


async def test_dimension_update_checks_live_catalog_and_layout(
    db_stack: DbStack,
) -> None:
    """验证维数覆盖与重置前均校验实时模型目录。Args: db_stack。"""
    path = ROOT + "/knowledge"

    _set_catalog(db_stack, is_available=False)
    unavailable = await db_stack.client.put(
        path, json={"values": {"embedding_dimensions": 2048}}
    )
    assert unavailable.status_code == 503

    _set_catalog(db_stack, assigned_dimensions=1024)
    mismatch = await db_stack.client.put(
        path, json={"values": {"embedding_dimensions": 2048}}
    )
    assert mismatch.status_code == 400
    assert mismatch.json()["details"][0]["field"] == (
        "values.embedding_dimensions"
    )

    _set_catalog(db_stack, assigned_dimensions=2048)
    valid = await db_stack.client.put(
        path, json={"values": {"embedding_dimensions": 2048}}
    )
    assert valid.status_code == 200
    assert any(
        i["key"] == "embedding_dimensions" and i["value"] == 2048
        for i in valid.json()["data"]
    )

    blocked_reset = await db_stack.client.post(path + ":reset")
    assert blocked_reset.status_code == 400

    _set_catalog(db_stack, assigned_dimensions=None)
    ok_reset = await db_stack.client.post(path + ":reset")
    assert ok_reset.status_code == 200


@pytest.mark.parametrize(
    ("values", "expected_field"),
    [
        ({"embedding_dimensions": 13}, "values.embedding_dimensions"),
        ({"embedding_batch_size": False}, "values.embedding_batch_size"),
        ({"embedding_api_key": "forbidden"}, "values.embedding_api_key"),
        ({"chunk_min_tokens": -1}, "values.chunk_min_tokens"),
        ({"asr_tail_silence_s": 0.0}, "values.asr_tail_silence_s"),
        ({"ingest_timeout_s": 1}, "values.__root__"),
    ],
)
async def test_invalid_values_are_rejected(
    db_stack: DbStack,
    values: dict[str, object],
    expected_field: str,
) -> None:
    """验证非法运行参数值被拒绝并返回字段错误。

    Args: db_stack, values, expected_field。
    """
    _set_catalog(db_stack, assigned_dimensions=None)
    response = await db_stack.client.put(
        ROOT + "/knowledge", json={"values": values}
    )
    assert response.status_code == 400
    details = response.json().get("details")
    assert details
    if expected_field != "values.__root__":
        assert details[0]["field"] == expected_field
