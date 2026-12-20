"""验证命令总线的键名、动作集合、应答形状与链路追踪信封契约。

链路传播规范见 observability §4.2。
"""

import asyncio
from base64 import b64decode
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest

from collector_server.apps.collect.bus.consumer import (
    SUPPORTED_ACTIONS,
    CommandConsumer,
    CommandOptions,
    CommandRequest,
)
from collector_server.apps.collect.drivers.opcua.pki import (
    issue_client_certificate,
)
from collector_server.apps.collect.drivers.opcua.security import load_identity
from collectwire import (
    ACTION_VALIDATE,
    ACTIONS,
    REPLY_PREFIX,
    REQUEST_KEY,
    STATUS_ERROR,
    STATUS_OK,
    TRACEPARENT_KEY,
    reply_key,
)
from collectwire.commands import ACTION_DISCOVER_CERTIFICATE
from collectwire.opcua import (
    CertificateDiscoveryIn,
    CertificateDiscoveryOut,
    ClientCertificateIssue,
)
from lib.logging import current_traceparent

SOURCE_ID = UUID("0192f000-0000-7000-8000-000000000001")  # 示例数据源 ID
NOW_MS = 1_767_323_045_000  # 固定基准毫秒时间戳
TRACEPARENT_PARTS = 4  # W3C traceparent 分段数


class CapturingTransport:
    """提供记录命令请求与应答的假总线传输件。"""

    def __init__(self, requests: list[dict[str, Any]]) -> None:
        """初始化假总线传输件。

        Args: requests。
        """
        self.requests = requests
        self.replies: list[dict[str, Any]] = []
        self.blocked_s: list[float] = []
        self.ttls_s: list[int] = []

    async def take(self, *, block_s: float) -> dict[str, Any] | None:
        """记录阻塞时长并弹出下一条命令请求。

        Args: block_s。
        """
        self.blocked_s.append(block_s)
        return self.requests.pop(0) if self.requests else None

    async def reply(self, request_id: str, payload: Any, *, ttl_s: int) -> None:
        """记录命令应答载荷与过期时间。

        Args: request_id, payload, ttl_s。
        """
        self.ttls_s.append(ttl_s)
        self.replies.append({"request_id": request_id, **dict(payload)})

    async def close(self) -> None:
        """关闭假总线传输件。"""
        return None  # noqa: RET501


class OfflineLocator:
    """提供始终返回无活跃会话的定位器假件。"""

    def __init__(self) -> None:
        """初始化离线定位器假件。"""
        self.asked: list[UUID] = []
        self.is_leader = True

    def session_of(self, source_id: UUID) -> None:
        """记录查询请求并返回空会话。

        Args: source_id。
        """
        self.asked.append(source_id)


def test_bus_keys_are_namespaced_by_the_owning_context() -> None:
    """验证命令请求与应答键名使用所属上下文前缀。"""
    assert (REQUEST_KEY, REPLY_PREFIX) == (
        "collect:cmd:req",
        "collect:cmd:reply",
    )


def test_reply_key_is_per_request() -> None:
    """验证应答键按请求 ID 唯一生成。"""
    assert reply_key("req-9") == "collect:cmd:reply:req-9"


def test_the_implemented_actions_are_a_subset_of_the_wire() -> None:
    """验证已实现命令动作是线上协议动作的子集且集合准确。"""
    assert set(SUPPORTED_ACTIONS) < set(ACTIONS)
    assert SUPPORTED_ACTIONS == (
        "browse",
        "browse_subtree",
        "discover_certificate",
        "read_client_certificate",
        "issue_client_certificate",
        "read",
        "write",
    )


def test_validate_is_on_the_wire_but_not_implemented_here_yet() -> None:
    """验证校验动作已声明在线上协议中但本服务暂未实现。"""
    assert ACTION_VALIDATE in ACTIONS
    assert ACTION_VALIDATE not in SUPPORTED_ACTIONS


def test_request_needs_an_absolute_deadline() -> None:
    """验证命令请求解析后保留绝对截止时间戳。"""
    request = CommandRequest.model_validate(
        {
            "request_id": "req-1",
            "action": "browse",
            "source_id": str(SOURCE_ID),
            "deadline_ms": NOW_MS,
        }
    )
    assert request.deadline_ms == NOW_MS


def test_unknown_fields_from_platform_do_not_break_parsing() -> None:
    """验证命令请求解析忽略未知扩展字段。"""
    request = CommandRequest.model_validate(
        {
            "request_id": "req-1",
            "action": "browse",
            "source_id": str(SOURCE_ID),
            "deadline_ms": NOW_MS,
            "invented_later": True,
        }
    )
    assert request.action == "browse"


async def test_failure_reply_carries_status_and_a_stable_reason() -> None:
    """验证失败应答携带错误状态与稳定的离线原因码。"""
    transport = CapturingTransport(
        [
            {
                "request_id": "req-1",
                "action": "browse",
                "source_id": str(SOURCE_ID),
                "deadline_ms": NOW_MS + 1000,
            }
        ]
    )
    consumer = CommandConsumer(
        transport=transport,
        locator=OfflineLocator(),
        options=CommandOptions(block_s=0.01, reply_ttl_s=60),
        clock=lambda: NOW_MS,
    )
    await consumer.handle_once()
    assert transport.replies[0]["status"] == STATUS_ERROR
    assert transport.replies[0]["reason"] == "source_offline"


def test_success_and_failure_use_two_stable_status_words() -> None:
    """验证命令应答成功与失败使用稳定状态字面量。"""
    assert (STATUS_OK, STATUS_ERROR) == ("ok", "error")


def test_traceparent_is_well_formed_even_without_a_request_context() -> None:
    """验证无请求上下文时生成的 traceparent 仍符合 W3C 格式。"""
    parts = current_traceparent().split("-")
    assert len(parts) == TRACEPARENT_PARTS
    assert (parts[0], parts[3]) == ("00", "01")


def test_the_envelope_key_for_the_trace_is_the_w3c_name() -> None:
    """验证信封链路追踪键名为标准 W3C 名称。"""
    assert TRACEPARENT_KEY == "traceparent"


async def test_discovery_command_does_not_require_a_saved_source(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证证书发现命令无需已保存数据源即可执行。

    Args: monkeypatch。
    """
    endpoint = "opc.tcp://aveva:48031/"
    certificate = CertificateDiscoveryOut(
        sha256="a" * 64, certificate_der="dGVzdA==", application_uri="urn:test"
    )

    async def discover(
        request: CertificateDiscoveryIn,
    ) -> CertificateDiscoveryOut:
        """校验目标端点并返回预置证书发现结果。

        Args: request。
        """
        assert request.endpoint == endpoint
        return certificate

    monkeypatch.setattr(
        "collector_server.apps.collect.bus.consumer.discover_certificate",
        discover,
    )
    transport = CapturingTransport(
        [
            {
                "request_id": "discovery-1",
                "action": ACTION_DISCOVER_CERTIFICATE,
                "deadline_ms": NOW_MS + 5000,
                "certificate_discovery": {"endpoint": endpoint},
            }
        ]
    )
    locator = OfflineLocator()
    consumer = CommandConsumer(
        transport=transport,
        locator=locator,
        options=CommandOptions(block_s=1, reply_ttl_s=10),
        clock=lambda: NOW_MS,
    )
    assert await consumer.handle_once()
    assert locator.asked == []
    assert transport.replies[0]["status"] == STATUS_OK
    assert transport.replies[0]["data"] == certificate.model_dump()


async def test_viewing_a_missing_identity_never_creates_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证读取不存在的客户端证书时不会自动创建文件。

    Args: tmp_path, monkeypatch。
    """
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    transport = CapturingTransport(
        [
            {
                "request_id": "certificate-1",
                "action": "read_client_certificate",
                "deadline_ms": NOW_MS + 5000,
            }
        ]
    )
    locator = OfflineLocator()
    consumer = CommandConsumer(
        transport=transport,
        locator=locator,
        options=CommandOptions(block_s=1, reply_ttl_s=10),
        clock=lambda: NOW_MS,
    )
    assert await consumer.handle_once()
    assert locator.asked == []
    assert transport.replies[0]["status"] == STATUS_OK
    assert transport.replies[0]["data"] == {"certificate_der": None}
    assert await asyncio.to_thread(lambda: list(tmp_path.iterdir())) == []


async def _certificate_reply(directory: Path) -> dict[str, Any]:
    """执行客户端证书读取命令并返回首条应答。

    Args: directory。
    """
    transport = CapturingTransport(
        [
            {
                "request_id": "certificate-2",
                "action": "read_client_certificate",
                "deadline_ms": NOW_MS + 5000,
                "path": "client.key.pem",
            }
        ]
    )
    consumer = CommandConsumer(
        transport=transport,
        locator=OfflineLocator(),
        options=CommandOptions(
            block_s=1, reply_ttl_s=10, opcua_pki_dir=directory
        ),
        clock=lambda: NOW_MS,
    )
    assert await consumer.handle_once()
    return transport.replies[0]


async def test_export_only_returns_the_selected_public_certificate(
    tmp_path: Path,
) -> None:
    """验证证书读取仅返回当前选中的公开证书内容。

    Args: tmp_path。
    """
    create = ClientCertificateIssue(
        actor_id=SOURCE_ID, expected_sha256=None, confirmed=False
    )
    issue_client_certificate(tmp_path, create)
    generated = load_identity(tmp_path)
    reply = await _certificate_reply(tmp_path)
    assert reply["status"] == STATUS_OK
    assert set(reply["data"]) == {"certificate_der"}
    assert b64decode(reply["data"]["certificate_der"]) == generated.certificate

    other = tmp_path / "other"
    other.mkdir()
    issue_client_certificate(other, create)
    manual = load_identity(other)
    (tmp_path / "client.der").write_bytes(manual.certificate)
    (tmp_path / "client.key.pem").write_bytes(manual.private_key)
    selected = await _certificate_reply(tmp_path)
    assert b64decode(selected["data"]["certificate_der"]) == manual.certificate
    assert (
        tmp_path / "generated" / "client.der"
    ).read_bytes() == generated.certificate


@pytest.mark.parametrize("data", [b"not a certificate", b"x" * 16385])
async def test_export_rejects_unparseable_or_oversized_data(
    tmp_path: Path, data: bytes
) -> None:
    """验证证书导出拒绝无法解析或超长的数据且不泄露路径。

    Args: tmp_path, data。
    """
    (tmp_path / "client.der").write_bytes(data)
    result = await _certificate_reply(tmp_path)
    assert result["status"] == STATUS_ERROR
    assert "data" not in result
    assert str(tmp_path) not in str(result)


@pytest.mark.parametrize(
    "fields",
    [
        {"source_id": SOURCE_ID},
        {"certificate_discovery": {"endpoint": "opc.tcp://host:4840"}},
    ],
)
def test_client_certificate_is_not_addressed_by_source_or_endpoint(
    fields: dict[str, object],
) -> None:
    """验证客户端证书命令不接受数据源或端点参数。

    Args: fields。
    """
    with pytest.raises(ValueError, match="不接受数据源或端点"):
        CommandRequest.model_validate(
            {
                "request_id": "test",
                "action": "read_client_certificate",
                "deadline_ms": NOW_MS + 5000,
                **fields,
            }
        )


async def test_only_explicit_issuance_publishes_the_client_certificate(
    tmp_path: Path,
) -> None:
    """验证仅显式签发命令会发布并更新客户端证书。

    Args: tmp_path。
    """
    command = {
        "request_id": "create-1",
        "action": "issue_client_certificate",
        "client_certificate_issue": {
            "actor_id": str(SOURCE_ID),
            "confirmed": False,
            "expected_sha256": None,
        },
        "deadline_ms": NOW_MS + 10000,
    }
    transport = CapturingTransport([command, command])
    locator = OfflineLocator()
    consumer = CommandConsumer(
        transport=transport,
        locator=locator,
        options=CommandOptions(
            block_s=1, reply_ttl_s=10, opcua_pki_dir=tmp_path
        ),
        clock=lambda: NOW_MS,
    )
    assert await consumer.handle_once()
    data = transport.replies[0]["data"]
    assert set(data) == {"certificate_der", "can_replace"}
    assert data["can_replace"] is True
    assert await consumer.handle_once()
    assert transport.replies[1]["reason"] == "client_certificate_changed"
    assert not locator.asked
    assert load_identity(tmp_path).certificate == b64decode(
        data["certificate_der"]
    )
