"""验证跨服务契约缓存、调用者权限自检、实时槽位解析与大屏高级手册扩展。"""

import asyncio
import json
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any, cast

import httpx
import pytest
from fastapi.testclient import TestClient

from lib.auth import (
    CallerContext,
    SignedContext,
    encode_identity,
    encode_permissions,
    sign_context,
    sign_named_context,
)
from lib.utils.timeutils import utcnow
from platform_server.app import build_app
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.mcp.binding_status import ProbeOptions, probe_node
from platform_server.apps.mcp.catalog import Catalog
from platform_server.apps.mcp.external_services import (
    ExternalSchemaCache,
    external_guards_for,
)
from platform_server.apps.mcp.gateway import (
    Execute,
    build_mcp_http_client,
    request_operation,
)
from platform_server.apps.mcp.manual import Describe, module_manual
from platform_server.apps.mcp.module_guide import resolve_binding_rows
from platform_server.apps.mcp.tools import ToolContext, invoke
from platform_server.settings import API_PREFIX, Settings
from unit.test_app_wiring import build_settings as build_wiring_settings

SERVICES_DIR = Path(__file__).resolve().parents[3]  # 所有后端服务根目录
PLATFORM_SCHEMA = SERVICES_DIR / "platform-server" / "openapi.json"  # 平台契约
OPCUA_SCHEMA = SERVICES_DIR / "opcua-server" / "openapi.json"  # OPC UA 契约
URL = f"{API_PREFIX}/mcp"  # MCP 入口路径
SignHeaders = Callable[..., dict[str, str]]  # 签名身份头生成函数类型


async def test_external_schema_cache_loads_available_and_skips_missing() -> (
    None
):
    """验证跨服务契约缓存并行拉取、跳过不可达服务并按 TTL 复用结果。"""
    opcua_doc = json.loads(OPCUA_SCHEMA.read_text(encoding="utf-8"))
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        """按服务路径模拟可用、404、无效 JSON 与网络错误。Args: request。"""
        calls.append(request.url.path)
        if request.url.path == "/api/v1/opcua/openapi.json":
            return httpx.Response(200, json=opcua_doc)
        if request.url.path == "/api/v1/hierarchy/openapi.json":
            return httpx.Response(404)
        if request.url.path == "/api/v1/knowledge/openapi.json":
            return httpx.Response(200, content=b"not-json")
        raise httpx.ConnectError("assistant offline")

    cache = ExternalSchemaCache()
    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(handler)
    ) as client:
        first = await cache.load(client)
        second = await cache.load(client)
    assert list(first) == ["opcua"]
    assert second == first
    assert cache.version == 1
    assert len(calls) == 4


async def test_unavailable_external_service_reports_clear_status() -> None:
    """验证未部署跨服务在 discover 与 lookup 时返回明确状态说明。"""
    catalog = Catalog(json.loads(PLATFORM_SCHEMA.read_text(encoding="utf-8")))
    result = catalog.discover("opcua", "")
    assert result["operations"] == []
    assert result["serviceStatus"] == {"opcua": "unavailable"}
    with pytest.raises(ValueError, match="未部署或暂不可达"):
        catalog.lookup("opcua.create_instance")


def test_caller_self_introspection_and_discover_overview(
    settings: Settings, sign: SignHeaders
) -> None:
    """验证经 MCP HTTP 入口调用时可自检当前账号身份与权限码。

    Args: settings, sign。
    """
    client = TestClient(build_app(settings))
    headers = {
        "Authorization": "Bearer test",
        **sign(("dashboard:view", "opcua:view", "ac:manage")),
    }
    discover_resp = client.post(
        URL,
        headers=headers,
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": "platform_discover", "arguments": {}},
        },
    ).json()
    overview = json.loads(discover_resp["result"]["content"][0]["text"])
    assert overview["caller"]["permissionCount"] == 3
    assert "opcua" in overview["services"]

    caller_resp = client.post(
        URL,
        headers=headers,
        json={
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {
                "name": "platform_describe",
                "arguments": {"topic": "caller"},
            },
        },
    ).json()
    caller_info = json.loads(caller_resp["result"]["content"][0]["text"])
    assert caller_info["authenticated"] is True
    assert caller_info["permissions"] == [
        "ac:manage",
        "dashboard:view",
        "opcua:view",
    ]
    assert caller_info["groupPermissions"]["opcua"] == ["opcua:view"]
    assert caller_info["groupPermissions"]["equipment"] == ["ac:manage"]


async def test_gateway_sends_json_accept_and_forwards_external_service() -> (
    None
):
    """验证网关适配器携带 JSON Accept 头并转发跨服务操作。"""
    opcua_doc = json.loads(OPCUA_SCHEMA.read_text(encoding="utf-8"))
    catalog = Catalog(
        json.loads(PLATFORM_SCHEMA.read_text(encoding="utf-8")),
        extra_schemas={"opcua": opcua_doc},
    )
    seen: list[tuple[str, str, str | None]] = []

    def edge(request: httpx.Request) -> httpx.Response:
        """校验跨服务转发路径与 Accept 头。Args: request。"""
        seen.append(
            (
                request.method,
                request.url.path,
                request.headers.get("accept"),
            )
        )
        return httpx.Response(200, json={"data": {"ports": [4840]}})

    op = catalog.lookup("opcua.get_port_pool")
    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(edge)
    ) as client:
        outcome = await request_operation(
            client, op, Execute(operation=op.name)
        )
    assert not outcome.has_failed
    assert seen == [
        ("GET", "/api/v1/opcua/instances/port-pool", "application/json")
    ]


def test_resolve_binding_rows_for_twin_view_and_twin2d_and_cards() -> None:
    """验证 3D 孪生、2D 孪生、表格、罗盘与列表类模块的实时槽位解析。"""
    catalog = Catalog(json.loads(PLATFORM_SCHEMA.read_text(encoding="utf-8")))
    twin_config: dict[str, Any] = {
        "twin": {
            "model": {
                "animations": {
                    "controls": [{"clip": "fan_spin", "name": "风机旋转"}]
                },
                "effect": {
                    "variables": [
                        {"key": "ambient", "label": "环境", "mode": "fixed"},
                        {"key": "speed", "label": "转速", "mode": "point"},
                    ]
                },
            },
            "parts": [
                {"id": "p0", "name": "外壳", "tint": None, "effect": None},
                {
                    "id": "p1",
                    "name": "压缩机",
                    "tint": {"mode": "stops"},
                    "effect": {"pattern": "pulse"},
                    "detail": {"fields": [{"key": "amp", "label": "电流"}]},
                },
            ],
            "anchors": [{"id": "a0", "name": "出水口"}],
            "panels": [
                {
                    "id": "pan0",
                    "name": "主面板",
                    "fields": [{"key": "temp", "label": "温度"}],
                }
            ],
            "arrows": [{"id": "ar0", "labelText": "供水"}],
            "flows": [{"id": "fl0", "name": "冷冻水"}],
        }
    }
    twin_rows = resolve_binding_rows(
        "twin-view",
        twin_config,
        [
            {"field_key": "modelEffectValues[1].value", "source_kind": "opcua"},
            {"field_key": "partValues[0].value", "source_kind": "opcua"},
            {"field_key": "flowValues[0].active", "source_kind": "static"},
        ],
        catalog.authoring,
    )
    by_slot = {(row["slot"], row["index"]): row for row in twin_rows}
    assert by_slot[("modelEffectValues", 1)]["entityId"] == "speed"
    assert by_slot[("modelEffectValues", 1)]["bound"] == {
        "modelEffectValues[1].value": "opcua"
    }
    assert by_slot[("partValues", 0)]["entityId"] == "p1"
    assert by_slot[("partEffectValues", 0)]["entityId"] == "p1"
    assert by_slot[("panelValues", 0)]["entityId"] == "pan0::temp"
    assert by_slot[("partFieldValues", 0)]["entityId"] == "p1::amp"
    assert by_slot[("flowValues", 0)]["bound"] == {
        "flowValues[0].active": "static"
    }

    twin2d_config: dict[str, Any] = {
        "twin2d": {
            "styles": [
                {
                    "id": "custom-pump",
                    "slots": [
                        {"key": "hz", "label": "频率", "kind": "number"},
                        {"key": "calc", "label": "派生", "kind": "derived"},
                    ],
                    "prims": [
                        {
                            "id": "p_hz",
                            "kind": "txt",
                            "src": {"kind": "slot", "slot": "hz"},
                        }
                    ],
                }
            ],
            "nodes": [
                {"id": "n1", "styleId": "water-tank", "label": "水箱"},
                {"id": "n2", "styleId": "heat-exchanger", "label": "换热器"},
                {"id": "n3", "styleId": "custom-pump", "label": "水泵"},
            ],
            "edges": [
                {
                    "id": "e1",
                    "from": {"nodeId": "n1"},
                    "to": {"nodeId": "n2"},
                }
            ],
        }
    }
    t2d_rows = resolve_binding_rows(
        "twin-2d-view",
        twin2d_config,
        [{"field_key": "nodeValues[2].value", "source_kind": "opcua"}],
        catalog.authoring,
    )
    val_rows = [row for row in t2d_rows if row["slot"] == "nodeValues"]
    assert [row["entityId"] for row in val_rows] == [
        "n1::temperature_c",
        "n1::level_pct",
        "n3::hz",
    ]
    assert val_rows[2]["bound"] == {"nodeValues[2].value": "opcua"}

    table_rows = resolve_binding_rows(
        "data-table",
        {
            "rows": [{"name": "1# 机"}],
            "columns": [
                {"key": "c1", "name": "功率"},
                {"key": "c2", "name": "电流"},
            ],
        },
        [{"field_key": "cellValues[0].c2", "source_kind": "opcua"}],
        catalog.authoring,
    )
    assert table_rows[0]["fieldKeys"] == [
        "cellValues[0].c1",
        "cellValues[0].c2",
    ]
    assert table_rows[0]["bound"] == {"cellValues[0].c2": "opcua"}

    compass_rows = resolve_binding_rows(
        "wind-compass",
        {},
        [{"field_key": "speed", "source_kind": "opcua"}],
        catalog.authoring,
    )
    assert len(compass_rows) == 3
    assert compass_rows[1]["bound"] == {"speed": "opcua"}

    card_rows = resolve_binding_rows(
        "data-card",
        {"cells": [{"label": "供水温度"}]},
        [{"field_key": "cellValues[0].value", "source_kind": "opcua"}],
        catalog.authoring,
    )
    assert card_rows[0]["entity"] == "供水温度"
    assert resolve_binding_rows("clock", {}, [], catalog.authoring) == []


def test_module_manual_attaches_presets_card_parts_and_resolved_rows() -> None:
    """验证手册输出 twin2dPresets、cardParts、reportBindingFlow 与绑定行。"""
    catalog = Catalog(json.loads(PLATFORM_SCHEMA.read_text(encoding="utf-8")))
    modules = load_module_catalog()

    def build(
        module_type: str, node: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        """构造指定模块类型的完整手册。Args: module_type, node。"""
        found = modules.find(module_type)
        assert found is not None
        spec = found.model_dump(by_alias=True)
        spec.update(chrome_keys=[], field_types=[], binding_data_types=[])
        return cast(
            dict[str, Any],
            module_manual(
                spec, node, Describe(module_type=module_type), catalog
            ),
        )

    t2d = build("twin-2d-view")
    assert len(t2d["advanced"]["twin2dPresets"]["nodeStyles"]) >= 19
    assert len(t2d["advanced"]["twin2dPresets"]["edgeStyles"]) == 5

    card = build(
        "data-card",
        {
            "id": str(uuid.uuid4()),
            "module_type": "data-card",
            "config_json": {"cells": [{"label": "冷机电流"}]},
            "bindings": [],
        },
    )
    assert len(card["advanced"]["cardParts"]) == 8
    assert card["bindings"]["resolvedBindingRows"][0]["entity"] == "冷机电流"

    report_view = build("report-view")
    assert report_view["advanced"]["reportBindingFlow"]["readLatestRender"] == (
        "reports.read_latest_render"
    )


async def test_caller_topic_with_explicit_context() -> None:
    """验证工具上下文传入 CallerContext 时 caller 专题返回完整身份。"""
    catalog = Catalog(json.loads(PLATFORM_SCHEMA.read_text(encoding="utf-8")))
    caller = CallerContext(
        user_id=uuid.uuid4(),
        username="agent-bot",
        role="operator",
        permissions=frozenset({"collect:view", "dashboard:edit"}),
    )
    async with httpx.AsyncClient(base_url="http://edge") as client:
        context = ToolContext(
            catalog, client, asyncio.Semaphore(1), caller=caller
        )
        reply = await invoke(context, "platform_describe", {"topic": "caller"})
    content = cast(list[dict[str, Any]], reply["content"])
    data = json.loads(str(content[0]["text"]))
    assert data["username"] == "agent-bot"
    assert data["permissions"] == ["collect:view", "dashboard:edit"]
    assert external_guards_for("unknown.op", is_read_only=True) == []


def _signed_headers(
    settings: Settings, codes: tuple[str, ...] = ("dashboard:view",)
) -> dict[str, str]:
    """基于本地测试配置签发有效边缘身份请求头。Args: settings, codes。"""
    secret = settings.edge_signing_secret.get_secret_value()
    user_id = str(uuid.uuid4())
    role = encode_identity("operator")
    permissions = encode_permissions(codes)
    expires_at = int(utcnow().timestamp()) + 300
    context = SignedContext(
        user_id=user_id,
        role=role,
        permissions_b64=permissions,
        expires_at=expires_at,
    )
    username = encode_identity("agent")
    return {
        "X-Auth-User-Id": user_id,
        "X-Auth-Username": username,
        "X-Auth-Role": role,
        "X-Auth-Permissions": permissions,
        "X-Auth-Exp": str(expires_at),
        "X-Auth-Sig": sign_context(secret, context),
        "X-Auth-Sig-V2": sign_named_context(secret, context, username),
    }


async def test_shared_mcp_client_isolates_auth_and_closes_on_shutdown() -> None:
    """验证共享 MCP 客户端无默认凭据、按请求隔离鉴权并支持回退与关停。"""
    app_settings = build_wiring_settings()
    app = build_app(app_settings)
    original_client = app.state.mcp_http_client
    assert isinstance(original_client, httpx.AsyncClient)
    assert isinstance(app.state.mcp_external_cache, ExternalSchemaCache)
    assert original_client.follow_redirects is False
    assert "authorization" not in {
        key.lower() for key in original_client.headers
    }

    seen_requests: list[tuple[str, str | None, str | None]] = []

    def edge_handler(request: httpx.Request) -> httpx.Response:
        """记录边缘请求头并为租户 Alpha 返回 Set-Cookie。Args: request。"""
        auth_header = request.headers.get("authorization")
        seen_requests.append(
            (request.url.path, auth_header, request.headers.get("cookie"))
        )
        if request.url.path.endswith("/openapi.json"):
            return httpx.Response(404)
        response_headers = (
            {"Set-Cookie": "session_id=tenant-alpha-secret; Path=/; HttpOnly"}
            if auth_header == "Bearer token-alpha"
            else {}
        )
        return httpx.Response(
            200, json={"data": {"items": []}}, headers=response_headers
        )

    shared_client = build_mcp_http_client(
        "http://edge", transport=httpx.MockTransport(edge_handler)
    )
    app.state.mcp_http_client = shared_client
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://testserver", timeout=10.0
        ) as api_client:
            first_headers = {
                "Authorization": "Bearer token-alpha",
                **_signed_headers(app_settings),
            }
            second_headers = {
                "Authorization": "Bearer token-beta",
                **_signed_headers(app_settings),
            }
            body = {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": "platform_read",
                    "arguments": {"operation": "design.list_dashboards"},
                },
            }
            first_reply = await api_client.post(
                URL, headers=first_headers, json=body
            )
            app.state.mcp_external_cache = ExternalSchemaCache()
            second_reply = await api_client.post(
                URL, headers=second_headers, json=body
            )
        assert first_reply.status_code == 200
        assert second_reply.status_code == 200
        assert not first_reply.json()["result"]["isError"]
        assert not second_reply.json()["result"]["isError"]
        assert len(shared_client.cookies.jar) == 0
        openapi_calls = [
            (auth, cookie)
            for path, auth, cookie in seen_requests
            if path.endswith("/openapi.json")
        ]
        assert len(openapi_calls) >= 8
        assert all(
            auth is None and cookie is None for auth, cookie in openapi_calls
        )
        business_calls = [
            (auth, cookie)
            for path, auth, cookie in seen_requests
            if path.endswith("/dashboards")
        ]
        assert business_calls == [
            ("Bearer token-alpha", None),
            ("Bearer token-beta", None),
        ]
        assert "authorization" not in {
            key.lower() for key in shared_client.headers
        }
    finally:
        await shared_client.aclose()

    mcp_hook = next(
        hook
        for hook in app.state.lifespan_runner.hooks
        if hook.name == "mcp_http_client"
    )
    assert mcp_hook.shutdown is not None
    await mcp_hook.shutdown()
    assert original_client.is_closed


async def test_mcp_call_falls_back_when_shared_client_is_absent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证共享客户端缺失或关闭时安全回退到无默认凭据临时客户端。

    Args: monkeypatch。
    """
    app_settings = build_wiring_settings()
    app = build_app(app_settings)
    await app.state.mcp_http_client.aclose()

    seen_auth: list[str | None] = []

    def fallback_handler(request: httpx.Request) -> httpx.Response:
        """拦截临时客户端请求并校验仅业务请求携带凭据。Args: request。"""
        if request.url.path.endswith("/openapi.json"):
            assert "authorization" not in {
                key.lower() for key in request.headers
            }
            return httpx.Response(404)
        seen_auth.append(request.headers.get("authorization"))
        return httpx.Response(200, json={"data": {"items": []}})

    real_async_client = httpx.AsyncClient

    class _FallbackClient(real_async_client):
        """挂载模拟传输层的无凭据临时客户端子类。"""

        def __init__(self, *args: Any, **kwargs: Any) -> None:
            """校验无默认请求头、禁跟随重定向并注入模拟传输。

            Args: args, kwargs。
            """
            assert "headers" not in kwargs
            assert kwargs.get("follow_redirects") is False
            kwargs["transport"] = httpx.MockTransport(fallback_handler)
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", _FallbackClient)
    transport = httpx.ASGITransport(app=app)
    async with real_async_client(
        transport=transport, base_url="http://testserver", timeout=10.0
    ) as api_client:
        reply = await api_client.post(
            URL,
            headers={
                "Authorization": "Bearer fallback-token",
                **_signed_headers(app_settings),
            },
            json={
                "jsonrpc": "2.0",
                "id": 9,
                "method": "tools/call",
                "params": {
                    "name": "platform_read",
                    "arguments": {"operation": "design.list_dashboards"},
                },
            },
        )
    assert reply.status_code == 200
    assert not reply.json()["result"]["isError"]
    assert seen_auth == ["Bearer fallback-token"]


async def test_probe_node_forwards_per_request_authorization_and_filters() -> (
    None
):
    """验证绑定探测按请求传递鉴权头且不修改共享客户端默认头。"""
    catalog = Catalog(json.loads(PLATFORM_SCHEMA.read_text(encoding="utf-8")))
    seen_auths: dict[str, str | None] = {}

    def serve(request: httpx.Request) -> httpx.Response:
        """记录点位与台账探测请求头并返回有效样本。Args: request。"""
        seen_auths[request.url.path] = request.headers.get("authorization")
        if request.url.path.endswith("/point-histories/latest"):
            return httpx.Response(
                200,
                json={
                    "data": {
                        "ts": "2026-12-22T01:00:00Z",
                        "quality": "good",
                        "value": 3.5,
                    }
                },
            )
        return httpx.Response(
            200,
            json={
                "data": {
                    "items": [
                        {
                            "code": "steam",
                            "ts": "2026-12-22T01:00:00Z",
                            "values": {"p1": "8.0"},
                            "computed": {},
                            "column_keys": ["p1"],
                            "is_missing": False,
                        }
                    ]
                }
            },
        )

    node: dict[str, Any] = {
        "id": "node-1",
        "bindings": [
            {
                "id": "1",
                "field_key": "nodeValues[0].value",
                "source_kind": "opcua",
                "node_key": "src:p1",
            },
            {
                "id": "2",
                "field_key": "nodeValues[1].value",
                "source_kind": "dataset",
                "detail_json": {"dataset_key": "ds:steam:p1"},
            },
            {
                "id": "3",
                "field_key": "otherSlot",
                "source_kind": "static",
                "static_value_json": 1,
            },
        ],
    }
    async with httpx.AsyncClient(
        base_url="http://edge",
        transport=httpx.MockTransport(serve),
        timeout=10.0,
    ) as client:
        report = await probe_node(
            catalog,
            client,
            node,
            options=ProbeOptions(field_key="nodeValues"),
            authorization="Bearer probe-secret",
        )
        assert "authorization" not in {key.lower() for key in client.headers}
    assert report["matched_count"] == 2
    assert seen_auths == {
        "/api/v1/platform/point-histories/latest": "Bearer probe-secret",
        "/api/v1/platform/dataset-tables:batch-latest": "Bearer probe-secret",
    }


@pytest.mark.parametrize(
    "raw_body", [b'{"value": NaN}', b'{"value": Infinity}']
)
async def test_gateway_rejects_non_standard_json_constants(
    raw_body: bytes,
) -> None:
    """验证网关解码拒绝 NaN/Infinity 等非标准 JSON 常量。Args: raw_body。"""
    catalog = Catalog(json.loads(PLATFORM_SCHEMA.read_text(encoding="utf-8")))
    op = catalog.lookup("design.list_dashboards")

    def serve(_request: httpx.Request) -> httpx.Response:
        """返回含非法 JSON 常量的响应体。Args: _request。"""
        return httpx.Response(
            200,
            content=raw_body,
            headers={"Content-Type": "application/json"},
        )

    async with httpx.AsyncClient(
        base_url="http://edge",
        transport=httpx.MockTransport(serve),
        timeout=10.0,
    ) as client:
        with pytest.raises(ValueError, match="非法 JSON 常量"):
            await request_operation(client, op, Execute(operation=op.name))
