"""全量结果导出的端到端契约与权限隔离验证。"""

import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession
from unit.database_fakes import MakerSessions

from integration.modeling_helpers import (
    HTTP_ACCEPTED,
    HTTP_OK,
    LOAD,
    PIPELINES,
    RUNS,
    TEMPERATURE,
    code_of,
    create_pipeline,
    data_of,
    drive_run,
    linear_graph,
)
from integration.test_modeling_api import _seed_ledger
from lib.objectstore import ObjectStoreError
from lib.testing import FakeObjectStore
from platform_server.apps.modeling.crud import node_run_crud

pytestmark = pytest.mark.requires_postgres

HTTP_NOT_FOUND = 404  # 资源不存在状态码
FRAME_EXPORT_MISSING = 41425  # 未保留全量结果错误码
SOURCE_NODE = "s"  # 取数节点标识
SOURCE_PORT = "frame"  # 取数输出端口标识


@dataclass(frozen=True)
class Setup:
    """导出测试共用的客户端、会话与对象存储句柄。"""

    client: httpx.AsyncClient
    session: AsyncSession
    sessions: MakerSessions
    store: FakeObjectStore


def _setup(
    client: httpx.AsyncClient,
    session: AsyncSession,
    sessions: MakerSessions,
    store: FakeObjectStore,
) -> Setup:
    """组装导出测试所需的依赖对象。

    Args: client, session, sessions, store。
    """
    return Setup(client=client, session=session, sessions=sessions, store=store)


async def _run_with(
    setup: Setup, code: str, *, is_keeping: bool
) -> dict[str, Any]:
    """创建并执行测试运行并返回运行详情。

    Args: setup, code, is_keeping。
    """
    await _seed_ledger(setup.client, setup.session, f"energy_{code}")
    pipeline = await create_pipeline(
        setup.client, code, linear_graph(f"energy_{code}")
    )
    response = await setup.client.post(
        f"{PIPELINES}/{pipeline['id']}:run",
        json={"trigger": "manual", "is_keeping_frames": is_keeping},
    )
    assert response.status_code == HTTP_ACCEPTED, response.text
    accepted = dict(data_of(response))
    await drive_run(setup.sessions, uuid.UUID(str(accepted["id"])), setup.store)
    return dict(data_of(await setup.client.get(f"{RUNS}/{accepted['id']}")))


async def test_the_run_says_whether_it_kept_the_frames(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
    object_store: FakeObjectStore,
) -> None:
    """验证运行详情如实标明是否保留全量结果。

    Args: app_client, db_session, worker_sessions, object_store。
    """
    setup = _setup(app_client, db_session, worker_sessions, object_store)
    kept = await _run_with(setup, "expkept", is_keeping=True)

    assert kept["is_keeping_frames"] is True


async def test_the_default_keeps_nothing(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
    object_store: FakeObjectStore,
) -> None:
    """验证未开启保留全量结果时不写出任何结果文件。

    Args: app_client, db_session, worker_sessions, object_store。
    """
    setup = _setup(app_client, db_session, worker_sessions, object_store)
    detail = await _run_with(setup, "expoff", is_keeping=False)

    assert detail["is_keeping_frames"] is False
    assert [key for key in object_store.objects if "/frames/" in key] == []


async def test_the_node_lists_which_ports_were_kept(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
    object_store: FakeObjectStore,
) -> None:
    """验证节点详情仅列出已保留端口名而不暴露对象键。

    Args: app_client, db_session, worker_sessions, object_store。
    """
    setup = _setup(app_client, db_session, worker_sessions, object_store)
    detail = await _run_with(setup, "expports", is_keeping=True)

    node = data_of(
        await app_client.get(f"{RUNS}/{detail['id']}/nodes/{SOURCE_NODE}")
    )
    assert node["exported_ports"] == [SOURCE_PORT]
    assert "object_key" not in str(node)


async def test_downloading_gives_a_csv_that_lines_up_with_the_ledger(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
    object_store: FakeObjectStore,
) -> None:
    """验证下载的 CSV 首列为时间戳并与台账字段对齐。

    Args: app_client, db_session, worker_sessions, object_store。
    """
    setup = _setup(app_client, db_session, worker_sessions, object_store)
    detail = await _run_with(setup, "expcsv", is_keeping=True)

    response = await app_client.get(
        f"{RUNS}/{detail['id']}/frames/{SOURCE_NODE}",
        params={"port": SOURCE_PORT},
    )
    assert response.status_code == HTTP_OK, response.text
    assert response.headers["content-type"].startswith("text/csv")
    assert "attachment" in response.headers["content-disposition"]
    head = response.text.splitlines()[0].split(",")
    assert head[0] == "__ts__"
    assert TEMPERATURE in head
    assert LOAD in head


async def test_existing_csv_metadata_remains_downloadable(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
    object_store: FakeObjectStore,
) -> None:
    """验证已有 CSV 结果元数据仍可正常下载。

    Args: app_client, db_session, worker_sessions, object_store。
    """
    setup = _setup(app_client, db_session, worker_sessions, object_store)
    detail = await _run_with(setup, "explegacy", is_keeping=False)
    run_id = str(detail["id"])
    node = await node_run_crud.get_node(
        db_session, run_id=uuid.UUID(run_id), node_id=SOURCE_NODE
    )
    assert node is not None
    key = f"modeling/runs/{run_id}/frames/{SOURCE_NODE}.{SOURCE_PORT}.csv"
    csv_payload = b"__ts__,value\r\n1,42\r\n"
    await object_store.put_bytes(key, csv_payload, content_type="text/csv")
    node.frames_json = {
        SOURCE_PORT: {
            "object_key": key,
            "row_count": 1,
            "size_bytes": len(csv_payload),
            "is_truncated": False,
        }
    }
    await db_session.flush()

    response = await app_client.get(
        f"{RUNS}/{run_id}/frames/{SOURCE_NODE}", params={"port": SOURCE_PORT}
    )
    assert response.status_code == HTTP_OK
    assert response.content == csv_payload


async def test_csv_upload_failure_does_not_fail_the_node_or_run(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
    object_store: FakeObjectStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证结果文件上传失败不会导致节点或运行失败。

    Args: app_client, db_session, worker_sessions, object_store, monkeypatch。
    """

    async def unavailable(_key: str, _path: Path, *, content_type: str) -> None:
        """模拟上传结果文件时对象存储不可用。

        Args: _key, _path, content_type。
        """
        assert content_type.startswith("text/csv")
        raise ObjectStoreError("对象存储暂不可写")

    monkeypatch.setattr(object_store, "upload_from", unavailable)
    setup = _setup(app_client, db_session, worker_sessions, object_store)
    detail = await _run_with(setup, "expio", is_keeping=True)

    assert detail["status"] == "succeeded"
    result = await app_client.get(f"{RUNS}/{detail['id']}/nodes/{SOURCE_NODE}")
    assert result.status_code == HTTP_OK
    node = data_of(result)
    assert node["status"] == "succeeded"
    assert node["exported_ports"] == []


async def test_a_run_that_kept_nothing_says_what_to_do(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
    object_store: FakeObjectStore,
) -> None:
    """验证未保留全量结果时下载接口返回明确提示。

    Args: app_client, db_session, worker_sessions, object_store。
    """
    setup = _setup(app_client, db_session, worker_sessions, object_store)
    detail = await _run_with(setup, "expnone", is_keeping=False)

    response = await app_client.get(
        f"{RUNS}/{detail['id']}/frames/{SOURCE_NODE}",
        params={"port": SOURCE_PORT},
    )
    assert response.status_code == HTTP_NOT_FOUND
    assert code_of(response) == FRAME_EXPORT_MISSING
    assert "保留全量结果" in response.json()["message"]
