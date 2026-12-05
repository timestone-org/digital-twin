"""自锁保护的集成用例：系统任何时刻都要留下一个**可用的**全权账号。

⚠ 已停用的全权账号不算数：它登录不了，也没人能再把它启用回来。
"""

import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass

import httpx
import pytest
from sqlalchemy import delete, func, select

from auth_server import app as auth_app
from auth_server.apps.auth.crud import role_crud, user_crud
from auth_server.apps.auth.models import AuditLog, Role, User
from auth_server.container import Container
from auth_server.settings import API_PREFIX
from lib.testing import deferred_commit_failure

pytestmark = pytest.mark.requires_postgres

SEED_PASSWORD = "Admin123456"
NEW_PASSWORD = "Passw0rd12345"
SELF_LOCKOUT = 40109
GUARD_CODES = ["role:manage", "user:grant", "user:view"]


async def login(
    client: httpx.AsyncClient, username: str, password: str
) -> dict[str, str]:
    response = await client.post(
        f"{API_PREFIX}/sessions",
        json={"username": username, "password": password},
    )
    assert response.status_code == 201, response.text[:200]
    token = response.json()["data"]["token"]["access_token"]
    return {"Authorization": f"Bearer {token}"}


async def admin(client: httpx.AsyncClient) -> dict[str, str]:
    return await login(client, "admin", SEED_PASSWORD)


async def role_id(client: httpx.AsyncClient, name: str) -> str:
    body = (
        await client.get(f"{API_PREFIX}/roles", headers=await admin(client))
    ).json()["data"]["items"]
    return next(item["id"] for item in body if item["name"] == name)


async def new_role(
    client: httpx.AsyncClient, name: str, codes: list[str]
) -> str:
    response = await client.post(
        f"{API_PREFIX}/roles",
        headers=await admin(client),
        json={"name": name, "codes": codes},
    )
    assert response.status_code == 201, response.text[:300]
    return response.json()["data"]["id"]


async def new_user(client: httpx.AsyncClient, username: str, role: str) -> str:
    response = await client.post(
        f"{API_PREFIX}/users",
        headers=await admin(client),
        json={
            "username": username,
            "email": f"{username}@example.com",
            "password": NEW_PASSWORD,
            "role_id": role,
        },
    )
    assert response.status_code == 201, response.text[:300]
    return response.json()["data"]["id"]


async def my_id(client: httpx.AsyncClient, headers: dict[str, str]) -> str:
    response = await client.get(f"{API_PREFIX}/users/me", headers=headers)
    return response.json()["data"]["id"]


async def all_codes(client: httpx.AsyncClient) -> list[str]:
    response = await client.get(
        f"{API_PREFIX}/users/me", headers=await admin(client)
    )
    return response.json()["data"]["permissions"]


async def test_a_disabled_super_admin_does_not_count_as_a_spare(
    app_client: httpx.AsyncClient,
) -> None:
    headers = await admin(app_client)
    dormant = await new_user(
        app_client, "sa-dormant", await role_id(app_client, "admin")
    )
    deactivated = await app_client.post(
        f"{API_PREFIX}/users/{dormant}:deactivate", headers=headers
    )
    narrow = await new_role(app_client, "sa_narrow", GUARD_CODES)
    response = await app_client.post(
        f"{API_PREFIX}/users/{await my_id(app_client, headers)}:assign-role",
        headers=headers,
        json={"role_id": narrow},
    )
    assert deactivated.status_code == 200, deactivated.text
    assert response.status_code == 400, response.text[:300]
    assert response.json()["code"] == SELF_LOCKOUT


async def test_a_disabled_super_admin_can_still_be_deleted(
    app_client: httpx.AsyncClient,
) -> None:
    headers = await admin(app_client)
    dormant = await new_user(
        app_client, "sa-retired", await role_id(app_client, "admin")
    )
    await app_client.post(
        f"{API_PREFIX}/users/{dormant}:deactivate", headers=headers
    )
    response = await app_client.delete(
        f"{API_PREFIX}/users/{dormant}", headers=headers
    )
    assert response.status_code == 204, response.text[:300]


async def test_editing_own_role_cannot_drop_the_codes_needed_to_manage(
    app_client: httpx.AsyncClient,
) -> None:
    own = await new_role(app_client, "sa_ops_admin", GUARD_CODES)
    await new_user(app_client, "sa-ops", own)
    headers = await login(app_client, "sa-ops", NEW_PASSWORD)
    response = await app_client.put(
        f"{API_PREFIX}/roles/{own}/permissions",
        headers=headers,
        json={"codes": ["user:view"]},
    )
    assert response.status_code == 400, response.text[:300]
    assert response.json()["code"] == SELF_LOCKOUT


async def test_stripping_the_last_super_admins_custom_role_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    headers = await admin(app_client)
    codes = await all_codes(app_client)
    everything = await new_role(app_client, "sa_everything", codes)
    moved = await app_client.post(
        f"{API_PREFIX}/users/{await my_id(app_client, headers)}:assign-role",
        headers=headers,
        json={"role_id": everything},
    )
    kept = [code for code in codes if code != "dashboard:view"]
    response = await app_client.put(
        f"{API_PREFIX}/roles/{everything}/permissions",
        headers=headers,
        json={"codes": kept},
    )
    assert moved.status_code == 200, moved.text
    assert response.status_code == 400, response.text[:300]
    assert response.json()["code"] == SELF_LOCKOUT
    # ⚠ 拒绝发生在 flush 之后：整笔必须回滚，角色上的码一条都不能少
    stored = await app_client.get(
        f"{API_PREFIX}/roles/{everything}", headers=headers
    )
    assert "dashboard:view" in stored.json()["data"]["permissions"]


async def test_editing_a_role_nobody_privileged_holds_still_works(
    app_client: httpx.AsyncClient,
) -> None:
    role = await new_role(app_client, "sa_plain", ["user:view"])
    await new_user(app_client, "sa-plain-holder", role)
    response = await app_client.put(
        f"{API_PREFIX}/roles/{role}/permissions",
        headers=await admin(app_client),
        json={"codes": ["route_rule:view"]},
    )
    assert response.status_code == 200, response.text[:300]


@dataclass(frozen=True)
class AuthorizationTargets:
    client: httpx.AsyncClient
    user_id: str
    role_id: str
    viewer_id: str


@pytest.fixture
async def authorization_targets(
    container: Container,
    _database_required: None,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncIterator[AuthorizationTargets]:
    name = f"sa_lock_{uuid.uuid4().hex[:12]}"
    password = await container.hasher.hash(NEW_PASSWORD)
    async with container.database.session() as session:
        actor = await user_crud.get_by_login(session, "admin")
        viewer = await role_crud.get_by_name(session, "viewer")
        assert actor is not None
        assert viewer is not None
        token = container.tokens.issue_pair(actor.id).access_token
        role = Role(name=name)
        user = User(
            username=name,
            email=f"{name}@example.com",
            hashed_password=password,
            role_id=viewer.id,
        )
        session.add_all([role, user])
        await session.flush()

    monkeypatch.setattr(
        auth_app, "build_container", lambda _settings: container
    )
    app = auth_app.build_app(container.settings)
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    try:
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://auth-test",
            headers={"Authorization": f"Bearer {token}"},
        ) as client:
            yield AuthorizationTargets(
                client, str(user.id), str(role.id), str(viewer.id)
            )
    finally:
        async with container.database.session() as session:
            await session.execute(delete(User).where(User.id == user.id))
            await session.execute(delete(Role).where(Role.id == role.id))
            await session.execute(
                delete(AuditLog).where(
                    AuditLog.target_id.in_([str(user.id), str(role.id)])
                )
            )


@pytest.mark.parametrize(
    ("method", "path", "success"),
    [
        ("POST", "/users/{user_id}:activate", 200),
        ("POST", "/users/{user_id}:deactivate", 200),
        ("DELETE", "/users/{user_id}", 204),
        ("POST", "/users/{user_id}:assign-role", 200),
        ("PUT", "/users/{user_id}/permissions", 200),
        ("PUT", "/roles/{role_id}/permissions", 200),
    ],
)
async def test_authorization_mutations_report_contention(
    authorization_targets: AuthorizationTargets,
    container: Container,
    method: str,
    path: str,
    success: int,
) -> None:
    client = authorization_targets.client
    target = authorization_targets.user_id
    role = authorization_targets.role_id
    url = f"{API_PREFIX}{path.format(user_id=target, role_id=role)}"
    body = _authorization_mutation_body(method, path, role)

    async with container.database.session() as lock_holder:
        locked = await lock_holder.scalar(
            select(
                func.pg_try_advisory_xact_lock(
                    func.hashtextextended("auth:authorization-mutation", 0)
                )
            )
        )
        assert locked is True
        rejected = await client.request(method, url, json=body)
    assert rejected.status_code == 409, rejected.text[:300]
    assert (
        await _authorization_audit_count(container, authorization_targets) == 0
    )

    unchanged = await client.get(f"{API_PREFIX}/users/{target}")
    assert unchanged.status_code == 200
    assert unchanged.json()["data"]["is_active"] is True
    assert (
        unchanged.json()["data"]["role"]["id"]
        == authorization_targets.viewer_id
    )
    assert unchanged.json()["data"]["direct_permissions"] == []
    unchanged_role = await client.get(f"{API_PREFIX}/roles/{role}")
    assert unchanged_role.json()["data"]["permissions"] == []

    applied = await client.request(method, url, json=body)
    assert applied.status_code == success, applied.text[:300]
    assert (
        await _authorization_audit_count(container, authorization_targets) == 1
    )


async def test_role_change_and_audit_roll_back_on_failed_commit(
    authorization_targets: AuthorizationTargets,
    container: Container,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = authorization_targets.client
    url = f"{API_PREFIX}/roles/{authorization_targets.role_id}"
    with monkeypatch.context() as patch:
        patch.setattr(
            container.database,
            "session",
            deferred_commit_failure(container.database.session),
        )
        rejected = await client.put(
            f"{url}/permissions", json={"codes": ["user:view"]}
        )
    assert rejected.status_code == 500
    assert (
        await _authorization_audit_count(container, authorization_targets) == 0
    )
    unchanged = await client.get(url)
    assert unchanged.json()["data"]["permissions"] == []


async def _authorization_audit_count(
    container: Container, targets: AuthorizationTargets
) -> int:
    async with container.database.session() as session:
        count = await session.scalar(
            select(func.count())
            .select_from(AuditLog)
            .where(AuditLog.target_id.in_([targets.user_id, targets.role_id]))
        )
        assert count is not None
        return count


def _authorization_mutation_body(
    method: str, path: str, role: str
) -> dict[str, str | list[str]] | None:
    if path.endswith(":assign-role"):
        return {"role_id": role}
    if method == "PUT":
        return {"codes": ["user:view"]}
    return None
