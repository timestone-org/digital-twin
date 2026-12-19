"""BUG-091/092/093/094 回归单测：MCP 网关限额、直传指南与容器回收。"""

from __future__ import annotations

import asyncio
import re
from dataclasses import replace
from pathlib import Path
from typing import cast
from unittest.mock import AsyncMock, MagicMock

import pytest

from platform_server import app as app_module
from platform_server import publisher, worker
from platform_server.ai_client import AiClient
from platform_server.apps.mcp import preview
from platform_server.apps.mcp.api import ToolCall, _tool_failure
from platform_server.apps.mcp.catalog import _authoring
from platform_server.apps.mcp.operation_guides import usage_guide_for
from platform_server.apps.mcp.topics import topic_manual
from platform_server.lease import Lease
from unit.wiring_fakes import (
    FakeDependency,
    LedgerLease,
    build_container,
    build_settings,
)

REPO_ROOT = Path(__file__).resolve().parents[5]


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
    """BUG-091: Docker 与 Windows 边缘网关均为 /api/v1/platform/mcp 放行 8m。"""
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
    """BUG-092: MCP 素材与 Word 导入指南全部对齐 S3 Presigned POST 契约。"""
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
    """BUG-093: 三种角色退出时均关闭 ai、history_database 与全部租约。"""
    ledger: list[str] = []
    container = replace(
        build_container(ledger, settings=build_settings()),
        ai=cast(AiClient, FakeDependency("ai", ledger)),
        report_scheduler_lease=cast(Lease, LedgerLease(ledger=ledger)),
    )

    hook_names = [
        hook.name for hook in app_module._hooks(container)
    ]  # pyright: ignore[reportPrivateUsage]
    for expected in (
        "ac_publish_lease",
        "ac_daily_lease",
        "dataset_lease",
        "dataset_retention_lease",
        "modeling_retention_lease",
        "report_scheduler_lease",
        "ai",
        "history_database",
        "viewer_database",
        "database",
    ):
        assert expected in hook_names

    await publisher._release(container)  # pyright: ignore[reportPrivateUsage]
    assert "ai" in ledger
    assert "history_database" in ledger
    assert "viewer_database" in ledger
    assert "ac_source" in ledger
    assert ledger.count("lease") == 7
    assert ledger[-1] == "database"

    ledger.clear()
    await worker._release(container)  # pyright: ignore[reportPrivateUsage]
    assert "ai" in ledger
    assert "command_bus" in ledger
    assert "pubsub" in ledger
    assert "viewer_database" in ledger
    assert "history_database" in ledger
    assert ledger.count("lease") == 7
    assert ledger[-1] == "database"


async def test_bug094_preview_suppresses_process_lookup_and_preserves_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """BUG-094: killpg 遇 ProcessLookupError 不跳过 wait 且保留原超时异常。"""
    process = MagicMock()
    process.pid = 999999
    process.returncode = None
    process.wait = AsyncMock()
    process.kill = MagicMock(side_effect=ProcessLookupError(3, "gone"))

    async def slow_communicate(_payload: bytes) -> tuple[bytes, bytes]:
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
    """BUG-094: 取消时 killpg 遇 ProcessLookupError 仍 wait 且保留取消。"""
    process = MagicMock()
    process.pid = 999998
    process.returncode = None
    process.wait = AsyncMock()
    process.kill = MagicMock(side_effect=ProcessLookupError(3, "gone"))

    async def cancel_communicate(_payload: bytes) -> tuple[bytes, bytes]:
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
    """BUG-331: killpg 遇 PermissionError 且 wait 超时时不覆盖超时异常。"""
    process = MagicMock()
    process.pid = 999997
    process.returncode = None

    async def stuck_wait() -> int:
        await asyncio.sleep(10)
        return 0

    async def slow_communicate(_payload: bytes) -> tuple[bytes, bytes]:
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
