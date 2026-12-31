"""验证 MCP 网关请求体限额、直传指南、角色停机释放与预览进程回收。"""

from __future__ import annotations

import asyncio
import re
from dataclasses import replace
from pathlib import Path
from typing import cast
from unittest.mock import AsyncMock, MagicMock

import pytest

from platform_server import app as app_module
from platform_server.ai_client import AiClient
from platform_server.apps.mcp import preview
from platform_server.apps.mcp.api import ToolCall, _tool_failure
from platform_server.apps.mcp.catalog import _authoring
from platform_server.apps.mcp.operation_guides import usage_guide_for
from platform_server.apps.mcp.topics import topic_manual
from platform_server.settings import ROLE_API, ROLE_PUBLISHER, ROLE_WORKER
from unit.wiring_fakes import (
    FakeDependency,
    build_container,
    build_settings,
)

REPO_ROOT = Path(__file__).resolve().parents[5]  # 仓库根目录路径


@pytest.mark.parametrize(
    "config_path",
    [
        "docker/nginx/nginx.conf.template",
        "docker/nginx/dt-edge.windows.conf",
    ],
)
def test_bug091_nginx_allows_8m_body_for_platform_mcp(
    config_path: str,
) -> None:
    """验证网关配置为平台 MCP 路由放行 8m 请求体。Args: config_path。"""
    text = (REPO_ROOT / config_path).read_text(encoding="utf-8")
    match = re.search(
        r"location\s+=\s+/api/v1/platform/mcp\s*\{(?P<body>[^}]*)\}",
        text,
        re.DOTALL,
    )
    assert match is not None, config_path
    body = match.group("body")
    assert "auth-inject.conf;" in body
    assert "proxy-common.conf;" in body
    assert re.search(r"\bclient_max_body_size\s+8m;", body)
    assert re.search(
        r"\bproxy_pass\s+http://\$(?:dt_)?platform_upstream\$request_uri;",
        body,
    )


def test_bug092_mcp_upload_guides_match_s3_presigned_post_contract() -> None:
    """验证 MCP 素材与报告上传指南对齐预签名 POST 契约。"""
    for operation in (
        "assets.presign",
        "assets.presign_replacement",
        "reports.issue_upload_ticket",
    ):
        guide = usage_guide_for(operation)
        assert guide is not None
        usage = str(guide["usage"])
        assert "HTTP POST" in usage
        assert "multipart/form-data" in usage
        assert "fields" in usage
        assert "file" in usage
        assert "HTTP PUT" not in usage
        assert "upload_url" not in usage

    authoring = _authoring()
    model_manual = topic_manual("model_effects", authoring)
    asset_flow = str(model_manual["assetUploadFlow"])
    assert "HTTP POST" in asset_flow
    assert "fields" in asset_flow
    assert "HTTP PUT" not in asset_flow
    assert "upload_url" not in asset_flow

    reports_manual = topic_manual("reports", authoring)
    flows = cast(dict[str, object], reports_manual["versionAndAsyncFlows"])
    word_flow = str(flows["wordImport"])
    assert "HTTP POST" in word_flow
    assert "fields" in word_flow
    assert "HTTP PUT" not in word_flow
    assert "upload_url" not in word_flow


async def test_bug093_all_roles_close_full_container() -> None:
    """验证各运行角色退出时均按各自角色关闭全部已装配资源与租约。"""
    ledger: list[str] = []
    api_container = replace(
        build_container(ledger, settings=build_settings(role=ROLE_API)),
        ai=cast(AiClient, FakeDependency("ai", ledger)),
    )
    api_hooks = [
        hook.name for hook in app_module._hooks(api_container)
    ]  # pyright: ignore[reportPrivateUsage]
    for expected in ("ai", "history_database", "database"):
        assert expected in api_hooks
    assert "viewer_database" not in api_hooks
    assert "lease" not in api_hooks
    assert "report_scheduler_lease" not in api_hooks

    await api_container.close()
    assert "ai" in ledger
    assert "history_database" in ledger
    assert "viewer_database" not in ledger
    assert "lease" not in ledger
    assert ledger[-1] == "database"

    ledger.clear()
    publisher_container = replace(
        build_container(ledger, settings=build_settings(role=ROLE_PUBLISHER)),
        ai=cast(AiClient, FakeDependency("ai", ledger)),
    )
    await publisher_container.close()
    assert "ai" in ledger
    assert "history_database" in ledger
    assert "viewer_database" in ledger
    assert "ac_source" in ledger
    assert ledger.count("lease") == 1
    assert "lease_redis" not in ledger
    assert ledger[-1] == "database"

    ledger.clear()
    worker_container = replace(
        build_container(ledger, settings=build_settings(role=ROLE_WORKER)),
        ai=cast(AiClient, FakeDependency("ai", ledger)),
    )
    await worker_container.close()
    assert "ai" in ledger
    assert "command_bus" in ledger
    assert "pubsub" in ledger
    assert "history_database" in ledger
    assert "viewer_database" not in ledger
    assert ledger.count("lease") == 6
    assert "lease_redis" in ledger
    assert ledger.index("lease_redis") > ledger.index("lease")
    assert ledger[-1] == "database"


async def test_bug094_preview_suppresses_process_lookup_and_preserves_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证预览超时清理遇进程消失仍等待回收并保留超时。Args: monkeypatch。"""
    process = MagicMock()
    process.pid = 999999
    process.returncode = None
    process.wait = AsyncMock()
    process.kill = MagicMock(side_effect=ProcessLookupError(3, "gone"))

    async def slow_communicate(_payload: bytes) -> tuple[bytes, bytes]:
        """模拟长时间未返回的预览子进程通信。Args: _payload。"""
        await asyncio.sleep(10)
        return (b"", b"")

    process.communicate = slow_communicate
    monkeypatch.setattr(preview, "RENDER_BUDGET", 0.02)
    monkeypatch.setattr(
        preview.asyncio,
        "create_subprocess_exec",
        AsyncMock(return_value=process),
    )
    if hasattr(preview.os, "killpg"):
        monkeypatch.setattr(
            preview.os,
            "killpg",
            MagicMock(side_effect=ProcessLookupError(3, "No such process")),
        )

    with pytest.raises(TimeoutError) as exc_info:
        await preview._browser(b"{}")  # pyright: ignore[reportPrivateUsage]

    process.wait.assert_awaited_once()
    failure = _tool_failure(
        exc_info.value,
        ToolCall(name="dashboard_preview", arguments={}),
        MagicMock(operations={}),
    )
    structured = cast(dict[str, object], failure["structuredContent"])
    error = cast(dict[str, object], structured["error"])
    assert error["code"] != "render_unavailable"


async def test_bug094_preview_preserves_cancellation_on_process_lookup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证预览取消清理遇进程消失仍等待回收并保留取消。Args: monkeypatch。"""
    process = MagicMock()
    process.pid = 999998
    process.returncode = None
    process.wait = AsyncMock()
    process.kill = MagicMock(side_effect=ProcessLookupError(3, "gone"))

    async def cancel_communicate(_payload: bytes) -> tuple[bytes, bytes]:
        """模拟通信过程中被取消。Args: _payload。"""
        raise asyncio.CancelledError

    process.communicate = cancel_communicate
    monkeypatch.setattr(
        preview.asyncio,
        "create_subprocess_exec",
        AsyncMock(return_value=process),
    )
    if hasattr(preview.os, "killpg"):
        monkeypatch.setattr(
            preview.os,
            "killpg",
            MagicMock(side_effect=ProcessLookupError(3, "No such process")),
        )

    with pytest.raises(asyncio.CancelledError):
        await preview._browser(b"{}")  # pyright: ignore[reportPrivateUsage]

    process.wait.assert_awaited_once()


async def test_bug331_preview_bounds_wait_and_suppresses_permission_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证预览清理遇权限错误且等待超时不覆盖超时异常。Args: monkeypatch。"""
    process = MagicMock()
    process.pid = 999997
    process.returncode = None

    async def stuck_wait() -> int:
        """模拟子进程等待长期挂起。"""
        await asyncio.sleep(10)
        return 0

    async def slow_communicate(_payload: bytes) -> tuple[bytes, bytes]:
        """模拟长时间未返回的预览子进程通信。Args: _payload。"""
        await asyncio.sleep(10)
        return (b"", b"")

    process.wait = stuck_wait
    process.communicate = slow_communicate
    process.kill = MagicMock(side_effect=PermissionError(1, "reused pgid"))
    monkeypatch.setattr(preview, "RENDER_BUDGET", 0.02)
    monkeypatch.setattr(preview, "_KILL_GRACE_S", 0.02)
    monkeypatch.setattr(
        preview.asyncio,
        "create_subprocess_exec",
        AsyncMock(return_value=process),
    )
    if hasattr(preview.os, "killpg"):
        monkeypatch.setattr(
            preview.os,
            "killpg",
            MagicMock(side_effect=PermissionError(1, "reused pgid")),
        )

    with pytest.raises(TimeoutError):
        await preview._browser(b"{}")  # pyright: ignore[reportPrivateUsage]
