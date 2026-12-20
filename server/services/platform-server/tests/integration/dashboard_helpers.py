"""提供大屏集成用例共用的项目、大屏、节点创建与响应解析辅助函数。"""

from typing import Any

import httpx

from platform_server.settings import API_PREFIX

PROJECTS_URL = f"{API_PREFIX}/dashboard-projects"  # 大屏项目接口路径
DASHBOARDS_URL = f"{API_PREFIX}/dashboards"  # 大屏接口路径
NODES_URL = f"{API_PREFIX}/dashboard-nodes"  # 大屏节点接口路径
BINDINGS_URL = f"{API_PREFIX}/dashboard-bindings"  # 大屏绑定接口路径
MODULE_TYPES_URL = f"{API_PREFIX}/module-types"  # 组件类型接口路径
HTTP_CREATED = 201  # 已创建状态码
HTTP_NO_CONTENT = 204  # 无内容状态码
HTTP_BAD_REQUEST = 400  # 错误请求状态码
HTTP_NOT_FOUND = 404  # 未找到状态码
HTTP_CONFLICT = 409  # 资源冲突状态码


def data_of(response: httpx.Response) -> dict[str, Any]:
    """提取响应信封中的 `data` 对象。Args: response。"""
    body: dict[str, Any] = response.json()
    payload = body["data"]
    assert isinstance(payload, dict)
    return payload


def details_of(response: httpx.Response) -> list[dict[str, Any]]:
    """提取响应信封中的 `details` 列表。Args: response。"""
    body: dict[str, Any] = response.json()
    return list(body["details"] or [])


def issue_fields(response: httpx.Response) -> list[tuple[str, str]]:
    """将 `details` 转换为字段与错误码元组列表。Args: response。"""
    return [(item["field"], item["code"]) for item in details_of(response)]


async def make_project(client: httpx.AsyncClient, name: str = "光伏") -> str:
    """创建大屏项目并返回其标识。Args: client, name。"""
    response = await client.post(PROJECTS_URL, json={"name": name})
    assert response.status_code == HTTP_CREATED
    return str(data_of(response)["id"])


async def make_dashboard(
    client: httpx.AsyncClient, *, project_id: str, name: str = "主屏"
) -> dict[str, Any]:
    """创建大屏并返回完整响应数据。Args: client, project_id, name。"""
    response = await client.post(
        DASHBOARDS_URL, json={"project_id": project_id, "name": name}
    )
    assert response.status_code == HTTP_CREATED
    return data_of(response)


def node_body(
    *,
    module_type: str = "header",
    parent_id: str | None = None,
    client_key: str | None = None,
) -> dict[str, Any]:
    """构造最小的节点创建请求体。Args: module_type, parent_id, client_key。"""
    body: dict[str, Any] = {
        "module_type": module_type,
        "x": 0,
        "y": 0,
        "w": 1920,
        "h": 96,
    }
    if parent_id is not None:
        body["parent_id"] = parent_id
    if client_key is not None:
        body["client_key"] = client_key
    return body


async def make_node(
    client: httpx.AsyncClient,
    *,
    dashboard_id: str,
    body: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """创建大屏节点并返回完整响应数据。Args: client, dashboard_id, body。"""
    response = await client.post(
        f"{DASHBOARDS_URL}/{dashboard_id}/nodes", json=body or node_body()
    )
    assert response.status_code == HTTP_CREATED
    return data_of(response)
