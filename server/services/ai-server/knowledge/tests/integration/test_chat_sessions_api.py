"""验证对话会话的增删改查、归档、权限隔离与并发锁契约。"""

import uuid

import httpx
import pytest
from integration.conftest import DbStack, HeaderFactory
from sqlalchemy import event

from knowledge_server.apps.chat.models import ChatMessage
from knowledge_server.settings import API_PREFIX

pytestmark = pytest.mark.requires_postgres

URL = f"{API_PREFIX}/chat-sessions"  # 对话会话接口路径


async def _create(client: httpx.AsyncClient, title: str = "") -> dict[str, str]:
    """创建对话会话并返回响应数据。Args: client, title。"""
    response = await client.post(URL, json={"title": title})
    assert response.status_code == 201, response.text
    return response.json()["data"]


async def test_empty_session_is_readable_but_not_listed(
    db_client: httpx.AsyncClient,
) -> None:
    """验证空会话可读取详情但不会出现在会话列表中。Args: db_client。"""
    made = await _create(db_client, "锅炉那几台")

    listed = await db_client.get(URL)
    detail = await db_client.get(f"{URL}/{made['id']}")

    assert listed.status_code == 200
    assert made["id"] not in [
        one["id"] for one in listed.json()["data"]["items"]
    ]
    assert detail.status_code == 200
    assert detail.json()["data"]["title"] == "锅炉那几台"
    assert detail.json()["data"]["messages"] == []


async def _add_message(stack: DbStack, session_id: str) -> None:
    """向指定会话写入一条用户测试消息。Args: stack, session_id。"""
    async with stack.sessions() as session:
        session.add(
            ChatMessage(
                session_id=uuid.UUID(session_id),
                seq=1,
                role="user",
                content_json={"text": "在吗"},
            )
        )
        await session.commit()


async def test_create_is_idempotent_under_the_same_key(
    db_client: httpx.AsyncClient,
) -> None:
    """验证相同幂等键重复创建会返回同一会话。Args: db_client。"""
    headers = {"Idempotency-Key": str(uuid.uuid4())}

    first = await db_client.post(URL, json={"title": "a"}, headers=headers)
    second = await db_client.post(URL, json={"title": "a"}, headers=headers)

    assert first.json()["data"]["id"] == second.json()["data"]["id"]


async def test_rename_bumps_the_row_version_and_archive_hides_it(
    db_client: httpx.AsyncClient,
) -> None:
    """验证重命名与归档均递增版本且归档后从默认列表隐藏。Args: db_client。"""
    made = await _create(db_client)

    renamed = await db_client.patch(
        f"{URL}/{made['id']}", json={"title": "改名了"}
    )
    archived = await db_client.patch(
        f"{URL}/{made['id']}", json={"is_archived": True}
    )
    live = await db_client.get(URL, params={"is_archived": "false"})

    assert renamed.json()["data"]["row_version"] == 2
    assert archived.json()["data"]["row_version"] == 3
    assert made["id"] not in [one["id"] for one in live.json()["data"]["items"]]


async def test_an_empty_patch_leaves_the_version_alone(
    db_client: httpx.AsyncClient,
) -> None:
    """验证空更新请求不会递增行版本号。Args: db_client。"""
    made = await _create(db_client)

    touched = await db_client.patch(f"{URL}/{made['id']}", json={})

    assert touched.json()["data"]["row_version"] == 1


async def test_null_on_a_non_nullable_field_is_refused(
    db_client: httpx.AsyncClient,
) -> None:
    """验证非空字段传入空值会被拒绝。Args: db_client。"""
    made = await _create(db_client)

    response = await db_client.patch(
        f"{URL}/{made['id']}", json={"title": None}
    )

    assert response.status_code == 400


async def test_delete_removes_it(db_client: httpx.AsyncClient) -> None:
    """验证删除会话后再次读取返回 404。Args: db_client。"""
    made = await _create(db_client)

    gone = await db_client.delete(f"{URL}/{made['id']}")
    after = await db_client.get(f"{URL}/{made['id']}")

    assert gone.status_code == 204
    assert after.status_code == 404


async def test_someone_elses_session_is_404_not_403(
    db_stack: DbStack, sign: HeaderFactory
) -> None:
    """验证访问或修改他人会话均返回 404。Args: db_stack, sign。"""
    made = await _create(db_stack.client)
    stranger = sign()

    read = await db_stack.client.get(f"{URL}/{made['id']}", headers=stranger)
    patched = await db_stack.client.patch(
        f"{URL}/{made['id']}", json={"title": "x"}, headers=stranger
    )

    assert read.status_code == 404
    assert patched.status_code == 404


async def test_the_list_only_shows_my_own(
    db_stack: DbStack, sign: HeaderFactory
) -> None:
    """验证会话列表仅返回当前用户的会话。Args: db_stack, sign。"""
    mine = await _create(db_stack.client)
    theirs = await db_stack.client.post(
        URL, json={"title": "别人的"}, headers=sign()
    )
    await _add_message(db_stack, mine["id"])
    await _add_message(db_stack, theirs.json()["data"]["id"])

    listed = await db_stack.client.get(URL)
    ids = [one["id"] for one in listed.json()["data"]["items"]]

    assert mine["id"] in ids
    assert theirs.json()["data"]["id"] not in ids


async def test_use_is_enough_and_nothing_less_gets_in(
    db_stack: DbStack, sign: HeaderFactory
) -> None:
    """验证会话创建要求具备使用权限。Args: db_stack, sign。"""
    reader = sign(codes=("knowledge:use",))
    nobody = sign(codes=())

    allowed = await db_stack.client.post(URL, json={}, headers=reader)
    denied = await db_stack.client.post(URL, json={}, headers=nobody)

    assert allowed.status_code == 201
    assert denied.status_code == 403


async def test_an_update_locks_the_row_before_checking_the_version(
    db_stack: DbStack,
) -> None:
    """验证更新会话时会在校验版本前加行锁。Args: db_stack。"""
    made = await _create(db_stack.client)
    seen: list[str] = []

    def record(*args: object) -> None:
        """记录执行过的 SQL 语句文本。Args: args。"""
        seen.append(str(args[2]))

    engine = db_stack.app.state.container.database.engine.sync_engine
    event.listen(engine, "before_cursor_execute", record)
    try:
        response = await db_stack.client.patch(
            f"{URL}/{made['id']}",
            json={"title": "改名了", "expected_version": 1},
        )
    finally:
        event.remove(engine, "before_cursor_execute", record)

    assert response.status_code == 200
    assert any(
        "kb_chat_sessions" in one and "FOR UPDATE" in one for one in seen
    )
