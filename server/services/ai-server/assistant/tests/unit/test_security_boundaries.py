"""AI 助手与模型供应商安全边界单测：凭据托管、SSRF 护栏与表格解压炸弹。"""

import datetime as dt
import io
import struct
import tracemalloc
import uuid
import zipfile
import zlib
from unittest.mock import AsyncMock

import httpx
import pytest
from pydantic import SecretStr, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from ai_assistant.apps.chat.services.perception import UnsupportedInput
from ai_assistant.apps.chat.services.perception.tables import parse_table
from ai_server.apps.llm_providers import crud
from ai_server.apps.llm_providers.errors import LlmProviderShapeRejected
from ai_server.apps.llm_providers.models import LlmProvider
from ai_server.apps.llm_providers.schemas import (
    LlmProbeIn,
    LlmProviderIn,
    LlmProviderUpdateIn,
)
from ai_server.apps.llm_providers.services import (
    probe_endpoint,
    provider_service,
)
from lib.crypto import SecretCipher


async def test_changing_provider_origin_without_new_api_key_is_rejected(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证更换供应商源站或降级 TLS 且未重填密钥时会被拒绝。

    Args: monkeypatch。
    """
    cipher = SecretCipher("k" * 32, label="test")
    pid = uuid.uuid4()
    now = dt.datetime.now(dt.UTC)
    row = LlmProvider(
        id=pid,
        name="prod-openai",
        kind="openai_compat",
        base_url="https://api.openai.com/v1",
        api_key_enc=cipher.encrypt("sk-live-secret-9999"),
        api_key_hint="…9999",
        is_enabled=True,
        models_json=[
            {
                "name": "gpt-4o",
                "kind": "chat",
                "has_vision": True,
                "dimensions": None,
            }
        ],
        notes="",
        created_at=now,
        updated_at=now,
    )
    monkeypatch.setattr(crud.provider, "get", AsyncMock(return_value=row))
    monkeypatch.setattr(
        crud.assignment, "purposes_of", AsyncMock(return_value=[])
    )
    session = AsyncMock(spec=AsyncSession)

    with pytest.raises(LlmProviderShapeRejected, match="API 密钥"):
        await provider_service.update_provider(
            session,
            pid,
            LlmProviderUpdateIn(base_url="https://attacker.invalid/steal"),
            cipher=cipher,
            actor="admin-1",
        )

    updated = await provider_service.update_provider(
        session,
        pid,
        LlmProviderUpdateIn(base_url="https://api.openai.com/v1/beta"),
        cipher=cipher,
        actor="admin-1",
    )
    assert updated.base_url == "https://api.openai.com/v1/beta"

    with pytest.raises(LlmProviderShapeRejected, match="API 密钥"):
        await provider_service.update_provider(
            session,
            pid,
            LlmProviderUpdateIn(base_url="http://api.openai.com/v1/beta"),
            cipher=cipher,
            actor="admin-1",
        )


async def test_same_host_tls_upgrade_keeps_key_blocks_downgrade(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证同主机默认端口升级 TLS 可保留密钥，换端口、降级或补填地址须重填。

    Args: monkeypatch。
    """
    cipher = SecretCipher("k" * 32, label="test")
    pid = uuid.uuid4()
    now = dt.datetime.now(dt.UTC)
    row = LlmProvider(
        id=pid,
        name="funasr-internal",
        kind="funasr",
        base_url="ws://speech.internal/recognize/",
        api_key_enc=cipher.encrypt("test-asr-credential"),
        api_key_hint="…tial",
        is_enabled=True,
        models_json=[
            {
                "name": "2pass",
                "kind": "asr",
                "has_vision": False,
                "dimensions": None,
            }
        ],
        notes="",
        created_at=now,
        updated_at=now,
    )
    monkeypatch.setattr(crud.provider, "get", AsyncMock(return_value=row))
    monkeypatch.setattr(
        crud.assignment, "purposes_of", AsyncMock(return_value=[])
    )
    session = AsyncMock(spec=AsyncSession)

    upgraded = await provider_service.update_provider(
        session,
        pid,
        LlmProviderUpdateIn(base_url="wss://speech.internal/new/"),
        cipher=cipher,
        actor="admin-1",
    )
    assert upgraded.base_url == "wss://speech.internal/new/"

    with pytest.raises(LlmProviderShapeRejected, match="API 密钥"):
        await provider_service.update_provider(
            session,
            pid,
            LlmProviderUpdateIn(base_url="ws://speech.internal/new/"),
            cipher=cipher,
            actor="admin-1",
        )

    row.base_url = "ws://speech.internal:10095/recognize/"
    with pytest.raises(LlmProviderShapeRejected, match="API 密钥"):
        await provider_service.update_provider(
            session,
            pid,
            LlmProviderUpdateIn(base_url="wss://speech.internal/new/"),
            cipher=cipher,
            actor="admin-1",
        )

    row.base_url = None
    with pytest.raises(LlmProviderShapeRejected, match="API 密钥"):
        await provider_service.update_provider(
            session,
            pid,
            LlmProviderUpdateIn(base_url="wss://speech.internal/new/"),
            cipher=cipher,
            actor="admin-1",
        )


@pytest.mark.parametrize(
    "bad_url",
    [
        "http://169.254.169.254/latest/meta-data",
        "http://100.100.100.200/latest/meta-data",
        "http://[fd00:ec2::254]/latest/meta-data",
        "http://[::ffff:169.254.169.254]/latest/meta-data",
        "http://[fe80::1]/v1",
        "http://0.0.0.0:8000/v1",
        "https://user:pass@api.openai.com/v1",
        "https://api.openai.com/v1#frag",
        "https://api.openai.com/v1?foo=bar",
    ],
)
def test_provider_url_blocks_cloud_metadata_userinfo_query_and_fragment(
    bad_url: str,
) -> None:
    """验证供应商端点拒绝云元数据、链路本地、凭据、查询串与片段地址。

    Args: bad_url。
    """
    with pytest.raises(ValidationError):
        LlmProviderIn.model_validate(
            {
                "name": "bad",
                "base_url": bad_url,
                "api_key": SecretStr("sk-test"),
                "models": [{"name": "m1", "kind": "chat"}],
            }
        )
    with pytest.raises(ValidationError):
        LlmProbeIn.model_validate(
            {
                "kind": "openai_compat",
                "base_url": bad_url,
                "api_key": SecretStr("sk-test"),
            }
        )


@pytest.mark.parametrize(
    "lan_url",
    [
        "http://127.0.0.1:11434/v1",
        "http://192.168.1.50:8000/v1",
        "http://10.0.0.8:8000/v1",
        "http://ollama:11434/v1",
    ],
)
def test_provider_url_allows_on_prem_lan_and_loopback_hosts(
    lan_url: str,
) -> None:
    """验证内网与本机部署的模型服务地址可通过校验。

    Args: lan_url。
    """
    item = LlmProviderIn.model_validate(
        {
            "name": "local-ollama",
            "base_url": lan_url,
            "api_key": SecretStr("sk-local"),
            "models": [{"name": "qwen2.5", "kind": "chat"}],
        }
    )
    assert item.base_url == lan_url


async def test_probe_rejects_metadata_and_fragment_before_sending() -> None:
    """探测端点不得向云元数据或带片段的 URL 发起任何出站请求。"""
    sent: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        """记录被触发的出站请求并返回空数据响应。

        Args: request。
        """
        sent.append(str(request.url))
        return httpx.Response(200, json={"data": []})

    for bad_url in (
        "http://169.254.169.254/latest/meta-data#",
        "http://100.100.100.200/latest",
        "https://api.example.com/v1#override",
    ):
        result = await probe_endpoint(
            base_url=bad_url,
            api_key="sk-test",
            timeout_s=1.0,
            transport=httpx.MockTransport(handler),
        )
        assert result.is_ok is False
    assert sent == []


def test_xlsx_decompression_bomb_with_spoofed_size_or_bzip2_is_rejected() -> (
    None
):
    """伪造 file_size 的 xlsx DEFLATE 炸弹与 BZIP2/LZMA 条目必须低内存拒收。"""
    big_xml = b"<workbook>" + b" " * (20 * 1024 * 1024) + b"</workbook>"
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("xl/workbook.xml", big_xml)
    raw = bytearray(buf.getvalue())
    lfh = raw.index(b"PK\x03\x04")
    cd = raw.index(b"PK\x01\x02")
    fake_crc = zlib.crc32(big_xml[:10]) & 0xFFFFFFFF
    struct.pack_into("<I", raw, lfh + 14, fake_crc)
    struct.pack_into("<I", raw, lfh + 22, 10)
    struct.pack_into("<I", raw, cd + 16, fake_crc)
    struct.pack_into("<I", raw, cd + 24, 10)

    tracemalloc.start()
    try:
        with pytest.raises(UnsupportedInput):
            parse_table("bomb.xlsx", bytes(raw))
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < 8 * 1024 * 1024

    bz2_buf = io.BytesIO()
    with zipfile.ZipFile(bz2_buf, "w", compression=zipfile.ZIP_BZIP2) as zf:
        zf.writestr("xl/workbook.xml", b"<workbook/>")
    with pytest.raises(UnsupportedInput, match="压缩"):
        parse_table("bz2.xlsx", bz2_buf.getvalue())
