"""工作流文件夹的层级、分页、权限及整批归类契约。"""

from collections.abc import Callable

import httpx
import pytest

from integration.modeling_helpers import PIPELINES, create_pipeline, data_of

pytestmark = pytest.mark.requires_postgres
FOLDERS = "/api/v1/platform/modeling-pipeline-folders"  # 文件夹接口路径
MOVE = f"{PIPELINES}:move"  # 工作流批量移动接口路径
MISSING_ID = "00000000-0000-4000-8000-000000000001"  # 不存在的资源标识
type SignHeaders = Callable[[tuple[str, ...]], dict[str, str]]


async def _folder(
    client: httpx.AsyncClient, name: str, parent_id: str | None = None
) -> str:
    """创建工作流文件夹并返回其标识。Args: client, name, parent_id。"""
    response = await client.post(
        FOLDERS, json={"name": name, "parent_id": parent_id}
    )
    assert response.status_code == 201, response.text
    identity = str(data_of(response)["id"])
    assert response.headers["Location"] == f"{FOLDERS}/{identity}"
    return identity


async def test_folder_filters_search_counts_and_move_before_pagination(
    app_client: httpx.AsyncClient,
) -> None:
    """验证文件夹筛选、检索、计数与移动先于分页生效。Args: app_client。"""
    root = await _folder(app_client, "空调预测")
    child = await _folder(app_client, "单机停机", root)
    outside = (await create_pipeline(app_client, "outside"))["id"]
    on = data_of(
        await app_client.post(
            PIPELINES, json={"code": "ac-on", "name": "开机", "folder_id": root}
        )
    )
    off = (await create_pipeline(app_client, "ac-off"))["id"]
    moved = await app_client.post(
        MOVE, json={"pipeline_ids": [on["id"], off, off], "folder_id": root}
    )
    assert data_of(moved)["moved_count"] == 1
    listing = data_of(
        await app_client.get(
            PIPELINES, params={"folder_id": root, "q": "ac-", "size": 1}
        )
    )
    assert listing["total"] == 2
    assert [item["id"] for item in listing["items"]] == [off]
    assert listing["items"][0]["folder_id"] == root
    unfiled = data_of(
        await app_client.get(PIPELINES, params={"folder_id": "root"})
    )
    assert [item["id"] for item in unfiled["items"]] == [outside]

    folders = data_of(await app_client.get(FOLDERS))
    assert folders["total"] == 2
    assert {
        item["id"]: (item["parent_id"], item["workflow_count"])
        for item in folders["items"]
    } == {root: (None, 2), child: (root, 0)}


async def test_move_is_atomic_and_folder_deletion_is_empty_only(
    app_client: httpx.AsyncClient,
) -> None:
    """验证批量移动具有原子性且仅空文件夹允许删除。Args: app_client。"""
    parent = await _folder(app_client, "项目")
    child = await _folder(app_client, "子文件夹", parent)
    workflow = (await create_pipeline(app_client, "protect-workflow"))["id"]
    assert (await app_client.delete(f"{FOLDERS}/{parent}")).status_code == 409
    assert (
        await app_client.post(
            MOVE,
            json={"pipeline_ids": [workflow, MISSING_ID], "folder_id": child},
        )
    ).status_code == 404
    assert (
        data_of(await app_client.get(f"{PIPELINES}/{workflow}"))["folder_id"]
        is None
    )
    assert (
        await app_client.post(
            MOVE, json={"pipeline_ids": [workflow], "folder_id": child}
        )
    ).status_code == 200
    assert (await app_client.delete(f"{FOLDERS}/{child}")).status_code == 409
    assert (
        await app_client.post(
            MOVE, json={"pipeline_ids": [workflow], "folder_id": None}
        )
    ).status_code == 200
    assert (await app_client.delete(f"{FOLDERS}/{child}")).status_code == 204
    assert (await app_client.delete(f"{FOLDERS}/{parent}")).status_code == 204
    assert (await app_client.delete(f"{FOLDERS}/{parent}")).status_code == 204
    assert (
        data_of(await app_client.get(f"{PIPELINES}/{workflow}"))["folder_id"]
        is None
    )


async def test_names_are_unique_per_parent_and_only_managers_can_write(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证同级目录重名校验及仅管理员可写权限。Args: app_client, sign。"""
    viewer = sign(("modeling:view",))
    assert (await app_client.get(FOLDERS, headers=viewer)).status_code == 200
    assert (
        await app_client.post(FOLDERS, json={"name": "只读"}, headers=viewer)
    ).status_code == 403
    assert (
        await app_client.post(
            MOVE,
            json={"pipeline_ids": [MISSING_ID], "folder_id": None},
            headers=viewer,
        )
    ).status_code == 403
    parent = await _folder(app_client, " 共同名称 ")
    child = await _folder(app_client, "共同名称", parent)
    assert (
        await app_client.post(FOLDERS, json={"name": "共同名称"})
    ).status_code == 409
    assert (
        await app_client.post(
            FOLDERS, json={"name": "无效", "parent_id": MISSING_ID}
        )
    ).status_code == 404
    renamed = await app_client.patch(
        f"{FOLDERS}/{child}", json={"name": "分析"}
    )
    assert (data_of(renamed)["name"], data_of(renamed)["parent_id"]) == (
        "分析",
        parent,
    )
    assert (
        await app_client.post(FOLDERS, json={"name": " "})
    ).status_code == 400


async def test_create_is_replayed_for_the_same_manager_and_idempotency_key(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证创建文件夹支持同用户同幂等键回放并拒绝冲突载荷。

    Args: app_client, sign。
    """
    headers = sign(("modeling:manage",))
    headers["Idempotency-Key"] = "folder-create-test"
    payload = {"name": "支持幂等"}
    first = await app_client.post(FOLDERS, json=payload, headers=headers)
    replay = await app_client.post(FOLDERS, json=payload, headers=headers)
    assert first.status_code == replay.status_code == 201
    assert data_of(first) == data_of(replay)
    assert first.headers["Location"] == replay.headers["Location"]
    conflict = await app_client.post(
        FOLDERS, json={"name": "不同"}, headers=headers
    )
    assert conflict.status_code == 409
