"""验证会话接口的归属隔离、幂等创建、归档、排序与模型档位契约。"""

import uuid
from collections.abc import Callable

import httpx
import pytest

from ai_assistant.apps.chat.deps import get_known_profiles, get_model_defaults
from ai_assistant.apps.chat.services.model_profiles import ModelDefaults
from integration.conftest import DbStack

pytestmark = pytest.mark.requires_postgres

# 身份头工厂类型
HeaderFactory = Callable[..., dict[str, str]]

SESSIONS_URL = "/api/v1/assistant/sessions"  # 会话接口路径
CAPABILITIES_URL = "/api/v1/assistant/capabilities"  # 能力接口路径
ASSISTANT_USE = "assistant:use"  # 助手使用权限码
DEFAULT_SURFACE = "dashboard-editor"  # 默认工作面标识
# 供应商形态的档位标识示例
PROVIDER_PROFILE = ("01a0649b-760e-769f-8ea2-b81c379730dc",)


def _data(response: httpx.Response) -> dict[str, object]:
    """提取响应体中的 data 对象。

    Args: response。
    """
    body = response.json()
    assert isinstance(body, dict)
    payload = body["data"]
    assert isinstance(payload, dict)
    return payload


def _items(response: httpx.Response) -> list[dict[str, object]]:
    """提取分页响应中的 items 列表。

    Args: response。
    """
    page = _data(response)
    rows = page["items"]
    assert isinstance(rows, list)
    return rows


async def _create(
    client: httpx.AsyncClient,
    headers: dict[str, str],
    *,
    surface_kind: str = DEFAULT_SURFACE,
    title: str = "",
) -> dict[str, object]:
    """创建测试会话并返回其 data 对象。

    Args: client, headers, surface_kind, title。
    """
    response = await client.post(
        SESSIONS_URL,
        headers=headers,
        json={"surface_kind": surface_kind, "title": title},
    )
    assert response.status_code == 201
    return _data(response)


async def test_a_session_can_live_on_the_2d_twin_surface(
    db_client: httpx.AsyncClient, sign: HeaderFactory
) -> None:
    """验证可在二维孪生工作面创建会话。

    Args: db_client, sign。
    """
    created = await _create(
        db_client, sign([ASSISTANT_USE]), surface_kind="twin2d-editor"
    )
    assert created["surface_kind"] == "twin2d-editor"


async def test_a_session_can_live_on_the_report_editor_surface(
    db_client: httpx.AsyncClient, sign: HeaderFactory
) -> None:
    """验证可在报表编辑工作面创建会话。

    Args: db_client, sign。
    """
    created = await _create(
        db_client, sign([ASSISTANT_USE]), surface_kind="report-editor"
    )
    assert created["surface_kind"] == "report-editor"


async def test_a_new_session_belongs_to_its_caller(
    db_client: httpx.AsyncClient, sign: HeaderFactory
) -> None:
    """验证新建会话的初始归属与默认字段。

    Args: db_client, sign。
    """
    headers = sign([ASSISTANT_USE])
    created = await _create(db_client, headers, title="配一张光伏屏")
    assert created["user_id"] == headers["X-Auth-User-Id"]
    assert created["title"] == "配一张光伏屏"
    assert created["row_version"] == 1
    assert created["is_archived"] is False


async def test_a_new_session_is_listed_for_its_owner(
    db_client: httpx.AsyncClient, sign: HeaderFactory
) -> None:
    """验证新建会话出现在所属用户的列表中。

    Args: db_client, sign。
    """
    headers = sign([ASSISTANT_USE])
    created = await _create(db_client, headers)
    response = await db_client.get(SESSIONS_URL, headers=headers)
    assert response.status_code == 200
    assert [row["id"] for row in _items(response)] == [created["id"]]


async def test_another_callers_session_is_absent_from_the_list(
    db_client: httpx.AsyncClient, sign: HeaderFactory
) -> None:
    """验证其他用户的会话不会出现在当前用户列表中。

    Args: db_client, sign。
    """
    await _create(db_client, sign([ASSISTANT_USE]))
    response = await db_client.get(SESSIONS_URL, headers=sign([ASSISTANT_USE]))
    assert _items(response) == []


async def test_another_callers_session_reads_as_missing_not_forbidden(
    db_client: httpx.AsyncClient, sign: HeaderFactory
) -> None:
    """验证读取他人会话返回 404 及指定错误码。

    Args: db_client, sign。
    """
    created = await _create(db_client, sign([ASSISTANT_USE]))
    response = await db_client.get(
        f"{SESSIONS_URL}/{created['id']}", headers=sign([ASSISTANT_USE])
    )
    assert response.status_code == 404
    assert response.json()["code"] == 42201


async def test_another_callers_session_cannot_be_deleted(
    db_client: httpx.AsyncClient, sign: HeaderFactory
) -> None:
    """验证删除他人会话返回 404。

    Args: db_client, sign。
    """
    created = await _create(db_client, sign([ASSISTANT_USE]))
    response = await db_client.delete(
        f"{SESSIONS_URL}/{created['id']}", headers=sign([ASSISTANT_USE])
    )
    assert response.status_code == 404


async def test_a_session_detail_starts_with_no_messages(
    db_client: httpx.AsyncClient, sign: HeaderFactory
) -> None:
    """验证新建会话详情初始消息列表为空。

    Args: db_client, sign。
    """
    headers = sign([ASSISTANT_USE])
    created = await _create(db_client, headers)
    response = await db_client.get(
        f"{SESSIONS_URL}/{created['id']}", headers=headers
    )
    assert _data(response)["messages"] == []


async def test_a_replayed_idempotency_key_creates_one_session(
    db_client: httpx.AsyncClient, sign: HeaderFactory
) -> None:
    """验证重放相同幂等键仅创建一条会话。

    Args: db_client, sign。
    """
    headers = {**sign([ASSISTANT_USE]), "Idempotency-Key": str(uuid.uuid4())}
    body = {"surface_kind": DEFAULT_SURFACE, "title": "只该建一条"}
    first = await db_client.post(SESSIONS_URL, headers=headers, json=body)
    second = await db_client.post(SESSIONS_URL, headers=headers, json=body)
    assert first.status_code == 201
    assert _data(second)["id"] == _data(first)["id"]
    listed = await db_client.get(SESSIONS_URL, headers=headers)
    assert len(_items(listed)) == 1


async def test_renaming_a_session_advances_its_row_version(
    db_client: httpx.AsyncClient, sign: HeaderFactory
) -> None:
    """验证重命名会话会递增行版本号。

    Args: db_client, sign。
    """
    headers = sign([ASSISTANT_USE])
    created = await _create(db_client, headers)
    response = await db_client.patch(
        f"{SESSIONS_URL}/{created['id']}",
        headers=headers,
        json={"title": "改过的标题"},
    )
    assert response.status_code == 200
    assert _data(response)["title"] == "改过的标题"
    assert _data(response)["row_version"] == 2


async def test_an_empty_patch_leaves_the_row_version_alone(
    db_client: httpx.AsyncClient, sign: HeaderFactory
) -> None:
    """验证空更新不会递增行版本号。

    Args: db_client, sign。
    """
    headers = sign([ASSISTANT_USE])
    created = await _create(db_client, headers)
    response = await db_client.patch(
        f"{SESSIONS_URL}/{created['id']}", headers=headers, json={}
    )
    assert _data(response)["row_version"] == 1


async def test_an_archived_session_is_kept_and_filterable(
    db_client: httpx.AsyncClient, sign: HeaderFactory
) -> None:
    """验证归档会话会被保留并支持按归档状态筛选。

    Args: db_client, sign。
    """
    headers = sign([ASSISTANT_USE])
    created = await _create(db_client, headers)
    await db_client.patch(
        f"{SESSIONS_URL}/{created['id']}",
        headers=headers,
        json={"is_archived": True},
    )
    live = await db_client.get(
        SESSIONS_URL, headers=headers, params={"is_archived": "false"}
    )
    archived = await db_client.get(
        SESSIONS_URL, headers=headers, params={"is_archived": "true"}
    )
    assert _items(live) == []
    assert [row["id"] for row in _items(archived)] == [created["id"]]


async def test_a_deleted_session_reads_as_missing(
    db_client: httpx.AsyncClient, sign: HeaderFactory
) -> None:
    """验证已删除会话再次读取返回 404。

    Args: db_client, sign。
    """
    headers = sign([ASSISTANT_USE])
    created = await _create(db_client, headers)
    removed = await db_client.delete(
        f"{SESSIONS_URL}/{created['id']}", headers=headers
    )
    reread = await db_client.get(
        f"{SESSIONS_URL}/{created['id']}", headers=headers
    )
    assert removed.status_code == 204
    assert reread.status_code == 404


async def test_the_list_puts_the_most_recently_updated_first(
    db_client: httpx.AsyncClient, sign: HeaderFactory
) -> None:
    """验证会话列表按最近更新时间倒序排列。

    Args: db_client, sign。
    """
    headers = sign([ASSISTANT_USE])
    older = await _create(db_client, headers, title="先建的")
    newer = await _create(db_client, headers, title="后建的")
    await db_client.patch(
        f"{SESSIONS_URL}/{older['id']}",
        headers=headers,
        json={"title": "又动过的"},
    )
    response = await db_client.get(SESSIONS_URL, headers=headers)
    assert [row["id"] for row in _items(response)] == [
        older["id"],
        newer["id"],
    ]


async def test_the_surface_kind_filter_narrows_the_list(
    db_client: httpx.AsyncClient, sign: HeaderFactory
) -> None:
    """验证列表支持按工作面类型过滤。

    Args: db_client, sign。
    """
    headers = sign([ASSISTANT_USE])
    await _create(db_client, headers, surface_kind="dashboard-editor")
    twin = await _create(db_client, headers, surface_kind="twin-editor")
    response = await db_client.get(
        SESSIONS_URL, headers=headers, params={"surface_kind": "twin-editor"}
    )
    assert [row["id"] for row in _items(response)] == [twin["id"]]


async def test_an_unregistered_surface_kind_is_refused(
    db_client: httpx.AsyncClient, sign: HeaderFactory
) -> None:
    """验证未注册的工作面过滤条件返回 400。

    Args: db_client, sign。
    """
    response = await db_client.get(
        SESSIONS_URL,
        headers=sign([ASSISTANT_USE]),
        params={"surface_kind": "dashboard-editorr"},
    )
    assert response.status_code == 400


async def test_a_caller_without_the_code_is_refused(
    db_client: httpx.AsyncClient, sign: HeaderFactory
) -> None:
    """验证缺少助手使用权限码的请求返回 403。

    Args: db_client, sign。
    """
    response = await db_client.get(
        SESSIONS_URL, headers=sign(["dashboard:view"])
    )
    assert response.status_code == 403


async def test_a_created_session_answers_with_its_location(
    db_client: httpx.AsyncClient, sign: HeaderFactory
) -> None:
    """验证创建会话响应携带正确的 Location 头。

    Args: db_client, sign。
    """
    headers = sign([ASSISTANT_USE])
    response = await db_client.post(
        SESSIONS_URL,
        headers=headers,
        json={"surface_kind": DEFAULT_SURFACE},
    )
    created = _data(response)
    assert response.headers["Location"] == f"{SESSIONS_URL}/{created['id']}"


async def test_a_session_remembers_which_model_it_was_switched_to(
    db_stack: DbStack,
) -> None:
    """验证会话可持久化切换后的模型档位与推理强度。

    Args: db_stack。
    """
    db_stack.app.dependency_overrides[get_known_profiles] = (
        lambda: PROVIDER_PROFILE
    )
    created = await db_stack.client.post(
        SESSIONS_URL, json={"surface_kind": DEFAULT_SURFACE}
    )
    session_id = created.json()["data"]["id"]
    patched = await db_stack.client.patch(
        f"{SESSIONS_URL}/{session_id}",
        json={"model_profile": PROVIDER_PROFILE[0], "reasoning_effort": "high"},
    )
    assert patched.status_code == 200
    body = patched.json()["data"]
    assert body["model_profile"] == PROVIDER_PROFILE[0]
    assert body["reasoning_effort"] == "high"


async def test_a_new_session_holds_a_provider_shaped_profile_id(
    db_stack: DbStack,
) -> None:
    """验证新建会话可写入供应商 UUID 形态的默认档位标识。

    Args: db_stack。
    """

    async def _load_defaults() -> ModelDefaults:
        """返回预设的供应商默认模型配置。"""
        return ModelDefaults(profile=PROVIDER_PROFILE[0], effort="medium")

    db_stack.app.dependency_overrides[get_model_defaults] = (
        lambda: _load_defaults
    )
    created = await db_stack.client.post(
        SESSIONS_URL, json={"surface_kind": DEFAULT_SURFACE}
    )
    assert created.status_code == 201
    assert _data(created)["model_profile"] == PROVIDER_PROFILE[0]


async def test_an_unknown_model_profile_is_rejected(
    db_client: httpx.AsyncClient,
) -> None:
    """验证更新未知模型档位时返回 400 及对应错误码。

    Args: db_client。
    """
    created = await db_client.post(
        SESSIONS_URL, json={"surface_kind": "dashboard-editor"}
    )
    session_id = created.json()["data"]["id"]
    rejected = await db_client.patch(
        f"{SESSIONS_URL}/{session_id}", json={"model_profile": "没这一路"}
    )
    assert rejected.status_code == 400
    assert rejected.json()["code"] == 42202


async def test_a_null_model_profile_is_rejected_and_leaves_the_row(
    db_client: httpx.AsyncClient,
) -> None:
    """验证显式置空模型档位会被拒绝且保留原值。

    Args: db_client。
    """
    created = await db_client.post(
        SESSIONS_URL, json={"surface_kind": "dashboard-editor"}
    )
    session_id = created.json()["data"]["id"]
    before = created.json()["data"]["model_profile"]
    rejected = await db_client.patch(
        f"{SESSIONS_URL}/{session_id}", json={"model_profile": None}
    )
    assert rejected.status_code == 400
    listed = await db_client.patch(
        f"{SESSIONS_URL}/{session_id}", json={"title": "改个名"}
    )
    assert listed.status_code == 200
    assert listed.json()["data"]["model_profile"] == before


def _default_route(capability: dict[str, object]) -> tuple[object, object]:
    """从能力响应中提取默认模型及对应推理档位。

    Args: capability。
    """
    listed = capability["models"]
    assert isinstance(listed, list)
    chosen = capability["default_model_id"]
    found = next(
        (
            one
            for one in listed
            if isinstance(one, dict) and one["id"] == chosen
        ),
        None,
    )
    has_effort = found is not None and bool(found["efforts"])
    return chosen, capability["default_effort"] if has_effort else None


async def test_a_new_session_is_stamped_with_the_route_the_panel_shows(
    db_client: httpx.AsyncClient, sign: HeaderFactory
) -> None:
    """验证新建会话记录的默认模型与推理档位与能力接口一致。

    Args: db_client, sign。
    """
    probed = await db_client.get(CAPABILITIES_URL)
    assert probed.status_code == 200
    profile, effort = _default_route(_data(probed))

    created = await _create(db_client, sign([ASSISTANT_USE]))

    assert created["model_profile"] == profile
    assert created["reasoning_effort"] == effort
