"""验证边缘鉴权校验端点的单次数据库查询预算契约。"""

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import httpx
import pytest
from sqlalchemy import event
from sqlalchemy.engine import Engine

from auth_server.settings import API_PREFIX, INTERNAL_PREFIX

pytestmark = pytest.mark.requires_postgres

VERIFY = f"{INTERNAL_PREFIX}/verify"  # 内部边缘鉴权校验端点
SEED_PASSWORD = "Admin123456"  # 种子管理员测试口令
EXPECTED_SELECTS = 2  # 单次鉴权校验允许的查询次数上限


async def admin_token(client: httpx.AsyncClient) -> str:
    """登录种子管理员并返回访问令牌字符串。

    Args: client。
    """
    response = await client.post(
        f"{API_PREFIX}/sessions",
        json={"username": "admin", "password": SEED_PASSWORD},
    )
    return response.json()["data"]["token"]["access_token"]


@contextmanager
def counted_selects() -> Iterator[list[str]]:
    """收集这段时间里发出的全部 SELECT 语句。"""
    seen: list[str] = []

    def record(
        _connection: Any,
        _cursor: Any,
        statement: str,
        _parameters: Any,
        _context: Any,
        _is_executemany: object,
    ) -> None:
        """记录执行语句中的查询语句。

        Args: _connection, _cursor, statement, _parameters,
            _context, _is_executemany。
        """
        if statement.lstrip().upper().startswith("SELECT"):
            seen.append(statement)

    event.listen(Engine, "before_cursor_execute", record)
    try:
        yield seen
    finally:
        event.remove(Engine, "before_cursor_execute", record)


async def test_verify_stays_within_its_select_budget(
    app_client: httpx.AsyncClient,
) -> None:
    """验证单次边缘鉴权请求发出的查询数符合预设预算。

    Args: app_client。
    """
    token = await admin_token(app_client)
    headers = {
        "Authorization": f"Bearer {token}",
        "X-Original-URI": f"{API_PREFIX}/users",
        "X-Original-Method": "GET",
    }
    assert (await app_client.get(VERIFY, headers=headers)).status_code == 200

    with counted_selects() as statements:
        response = await app_client.get(VERIFY, headers=headers)

    assert response.status_code == 200
    assert len(statements) == EXPECTED_SELECTS, statements
