"""验证上位机身份管理接口：会话查询、凭据与信任证书契约。"""

from uuid import uuid4

import httpx
import pytest

from integration.security_helpers import (
    INSTANCES,
    Headers,
    certificate_pair,
    create_security_instance,
)
from opcua_server.apps.instance.deps import (
    PERM_MANAGE,
    PERM_OPERATE,
    PERM_VIEW,
)

pytestmark = pytest.mark.requires_postgres

OK = 200  # 成功状态码
CREATED = 201  # 已创建状态码
NO_CONTENT = 204  # 无内容状态码
BAD_REQUEST = 400  # 请求错误状态码
FORBIDDEN = 403  # 无权限状态码
NOT_FOUND = 404  # 未找到状态码
CONFLICT = 409  # 资源冲突状态码
CODE_CREDENTIAL_TAKEN = 42115  # 凭据重名错误码
CODE_CERTIFICATE_DUPLICATE = 42116  # 证书重复错误码
CODE_CERTIFICATE_NOT_FOUND = 42114  # 证书不存在错误码

MIN_PASSWORD_LENGTH = 12  # 口令最小长度


@pytest.mark.usefixtures("clean_tables")
async def test_sessions_are_empty_when_stopped(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证实例未运行时会话列表返回空数组。

    Args: client, sign_headers。
    """
    instance_id = await create_security_instance(client, sign_headers)
    response = await client.get(
        f"{INSTANCES}/{instance_id}/sessions", headers=sign_headers(PERM_VIEW)
    )
    assert response.status_code == OK
    assert response.json()["data"] == []


@pytest.mark.usefixtures("clean_tables")
async def test_credential_password_is_returned_exactly_once(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证明文口令仅在创建时返回一次，列表不暴露口令字段。

    Args: client, sign_headers。
    """
    instance_id = await create_security_instance(client, sign_headers)
    created = await client.post(
        f"{INSTANCES}/{instance_id}/credentials",
        json={"username": "scada01"},
        headers=sign_headers(PERM_MANAGE),
    )
    assert created.status_code == CREATED
    body = created.json()["data"]
    assert len(body["password"]) >= MIN_PASSWORD_LENGTH

    listed = await client.get(
        f"{INSTANCES}/{instance_id}/credentials",
        headers=sign_headers(PERM_MANAGE),
    )
    entries = listed.json()["data"]
    assert entries[0]["username"] == "scada01"
    assert "password" not in entries[0]
    assert "hashed_password" not in entries[0]


@pytest.mark.usefixtures("clean_tables")
async def test_credential_accepts_an_explicit_password(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证创建凭据时支持传入指定口令。

    Args: client, sign_headers。
    """
    instance_id = await create_security_instance(client, sign_headers)
    created = await client.post(
        f"{INSTANCES}/{instance_id}/credentials",
        json={"username": "scada02", "password": "correct-horse-battery"},
        headers=sign_headers(PERM_MANAGE),
    )
    assert created.json()["data"]["password"] == "correct-horse-battery"


@pytest.mark.usefixtures("clean_tables")
async def test_short_password_is_rejected(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证过短的口令在入参校验阶段被拒绝。

    Args: client, sign_headers。
    """
    instance_id = await create_security_instance(client, sign_headers)
    response = await client.post(
        f"{INSTANCES}/{instance_id}/credentials",
        json={"username": "scada03", "password": "short"},
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.status_code == BAD_REQUEST


@pytest.mark.usefixtures("clean_tables")
async def test_credentials_require_manage(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证查询凭据需要管理权限。

    Args: client, sign_headers。
    """
    instance_id = await create_security_instance(client, sign_headers)
    response = await client.get(
        f"{INSTANCES}/{instance_id}/credentials",
        headers=sign_headers(PERM_VIEW, PERM_OPERATE),
    )
    assert response.status_code == FORBIDDEN


@pytest.mark.usefixtures("clean_tables")
async def test_credential_can_be_deleted(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证删除凭据返回 204。

    Args: client, sign_headers。
    """
    instance_id = await create_security_instance(client, sign_headers)
    created = await client.post(
        f"{INSTANCES}/{instance_id}/credentials",
        json={"username": "gone"},
        headers=sign_headers(PERM_MANAGE),
    )
    credential_id = created.json()["data"]["credential"]["id"]
    response = await client.delete(
        f"{INSTANCES}/{instance_id}/credentials/{credential_id}",
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.status_code == NO_CONTENT


@pytest.mark.usefixtures("clean_tables")
async def test_deleting_unknown_credential_is_404(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证删除不存在的凭据返回 404 及业务错误码。

    Args: client, sign_headers。
    """
    instance_id = await create_security_instance(client, sign_headers)
    unknown = "3fa85f64-5717-4562-b3fc-2c963f66afa6"
    response = await client.delete(
        f"{INSTANCES}/{instance_id}/credentials/{unknown}",
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.status_code == NOT_FOUND
    assert response.json()["code"] == 42111


@pytest.mark.usefixtures("clean_tables")
async def test_certificate_is_registered_by_fingerprint(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证登记证书后返回指纹与解析后的主体。

    Args: client, sign_headers。
    """
    instance_id = await create_security_instance(client, sign_headers)
    cert_pem, _ = certificate_pair()
    created = await client.post(
        f"{INSTANCES}/{instance_id}/trusted-certificates",
        json={"certificate_pem": cert_pem},
        headers=sign_headers(PERM_MANAGE),
    )
    assert created.status_code == CREATED
    body = created.json()["data"]
    assert len(body["fingerprint"]) == 64
    assert "test-scada" in body["subject"]


@pytest.mark.usefixtures("clean_tables")
async def test_certificate_with_a_private_key_is_rejected(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证携带私钥的证书输入被拒绝。

    Args: client, sign_headers。
    """
    instance_id = await create_security_instance(client, sign_headers)
    cert_pem, key_pem = certificate_pair()
    response = await client.post(
        f"{INSTANCES}/{instance_id}/trusted-certificates",
        json={"certificate_pem": cert_pem + key_pem},
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.status_code == BAD_REQUEST
    assert response.json()["code"] == 42112


@pytest.mark.usefixtures("clean_tables")
async def test_unparseable_certificate_is_rejected(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证无法解析的证书内容返回 400。

    Args: client, sign_headers。
    """
    instance_id = await create_security_instance(client, sign_headers)
    response = await client.post(
        f"{INSTANCES}/{instance_id}/trusted-certificates",
        json={"certificate_pem": "-----BEGIN CERTIFICATE-----\nnope\n"},
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.status_code == BAD_REQUEST


@pytest.mark.usefixtures("clean_tables")
async def test_certificate_can_be_revoked(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证撤销证书返回 204 且列表移除该证书。

    Args: client, sign_headers。
    """
    instance_id = await create_security_instance(client, sign_headers)
    cert_pem, _ = certificate_pair()
    created = await client.post(
        f"{INSTANCES}/{instance_id}/trusted-certificates",
        json={"certificate_pem": cert_pem},
        headers=sign_headers(PERM_MANAGE),
    )
    certificate_id = created.json()["data"]["id"]
    revoked = await client.delete(
        f"{INSTANCES}/{instance_id}/trusted-certificates/{certificate_id}",
        headers=sign_headers(PERM_MANAGE),
    )
    assert revoked.status_code == NO_CONTENT
    listed = await client.get(
        f"{INSTANCES}/{instance_id}/trusted-certificates",
        headers=sign_headers(PERM_MANAGE),
    )
    assert listed.json()["data"] == []


@pytest.mark.usefixtures("clean_tables")
async def test_security_endpoints_reject_unknown_instance(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证实例不存在时会话、凭据与证书接口均返回 404。

    Args: client, sign_headers。
    """
    unknown = "3fa85f64-5717-4562-b3fc-2c963f66afa6"
    for suffix, headers in (
        ("sessions", sign_headers(PERM_VIEW)),
        ("credentials", sign_headers(PERM_MANAGE)),
        ("trusted-certificates", sign_headers(PERM_MANAGE)),
    ):
        response = await client.get(
            f"{INSTANCES}/{unknown}/{suffix}", headers=headers
        )
        assert response.status_code == NOT_FOUND, suffix


@pytest.mark.usefixtures("clean_tables")
async def test_a_duplicate_username_is_a_conflict(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证同一实例下重复创建同名凭据返回 409。

    Args: client, sign_headers。
    """
    instance_id = await create_security_instance(client, sign_headers)
    for _ in range(2):
        response = await client.post(
            f"{INSTANCES}/{instance_id}/credentials",
            json={"username": "twice"},
            headers=sign_headers(PERM_MANAGE),
        )
    assert response.status_code == CONFLICT
    assert response.json()["code"] == CODE_CREDENTIAL_TAKEN


@pytest.mark.usefixtures("clean_tables")
async def test_registering_the_same_certificate_twice_is_a_conflict(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证重复登记同一张证书返回 409。

    Args: client, sign_headers。
    """
    instance_id = await create_security_instance(client, sign_headers)
    cert_pem, _ = certificate_pair()
    for _ in range(2):
        response = await client.post(
            f"{INSTANCES}/{instance_id}/trusted-certificates",
            json={"certificate_pem": cert_pem},
            headers=sign_headers(PERM_MANAGE),
        )
    assert response.status_code == CONFLICT
    assert response.json()["code"] == CODE_CERTIFICATE_DUPLICATE


@pytest.mark.usefixtures("clean_tables")
async def test_revoking_an_unknown_certificate_is_404(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证撤销不存在的证书返回 404 及业务错误码。

    Args: client, sign_headers。
    """
    instance_id = await create_security_instance(client, sign_headers)
    response = await client.delete(
        f"{INSTANCES}/{instance_id}/trusted-certificates/{uuid4()}",
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.status_code == NOT_FOUND
    assert response.json()["code"] == CODE_CERTIFICATE_NOT_FOUND
