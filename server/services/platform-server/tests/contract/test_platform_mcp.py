"""验证远程 MCP 的发现、协议校验、权限转发与预览契约。"""

import asyncio
import base64
import json
from collections.abc import Callable
from pathlib import Path
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi.testclient import TestClient

from platform_server.app import build_app
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.dashboard.services.node_edits import EditBatch
from platform_server.apps.mcp import api as mcp_api
from platform_server.apps.mcp import preview, tools
from platform_server.apps.mcp.candidates import candidate
from platform_server.apps.mcp.catalog import Catalog
from platform_server.apps.mcp.gateway import Execute, request_operation
from platform_server.apps.mcp.manual import (
    Describe,
    assets_by_reference,
    module_manual,
)
from platform_server.apps.mcp.tools import ToolContext, invoke
from platform_server.deps import REQUIRED_CODES_ATTR, get_caller
from platform_server.settings import API_PREFIX, Settings

URL = f"{API_PREFIX}/mcp"  # MCP 服务入口路径
SignHeaders = Callable[..., dict[str, str]]  # 签名身份头生成函数类型
DOC_ID = "891d0394-e0b2-41f1-b4a1-a65ba88bcfe4"  # 测试用大屏标识
# 平台接口契约文件
SCHEMA = Path(__file__).resolve().parents[2] / "openapi.json"


@pytest.fixture(scope="module")
def catalog() -> Catalog:
    """加载平台接口契约目录测试夹具。"""
    return Catalog(json.loads(SCHEMA.read_text()))


def test_discovery_loads_raw_contracts_only_on_demand(catalog: Catalog) -> None:
    """验证发现接口仅按需返回详细契约并隐藏内部路由。Args: catalog。"""
    groups = catalog.discover("", "")
    assert {
        "design",
        "collection",
        "ledger",
        "equipment",
        "effects",
        "reports",
        "modeling",
        "runtime_params",
        "opcua",
        "hierarchy",
        "knowledge",
        "assistant",
    } <= set(groups["groups"])
    assert set(groups["groupDescriptions"]) == set(groups["groups"])
    assert {item["topic"] for item in groups["topics"]} == {
        "tools",
        "caller",
        "collection",
        "ledger",
        "equipment",
        "modeling",
        "reports",
        "dashboard_appearance",
        "model_effects",
        "bindings",
        "opcua",
        "hierarchy",
        "knowledge",
        "workflows",
    }
    assert len(groups["tools"]) == 5
    assert groups["startHere"]
    assert "components" not in str(catalog.discover("bindings", "绑定"))
    detail = catalog.describe("bindings.create_binding")
    body = detail["body"]["$ref"].split("/")[-1]
    assert "field_key" in detail["components"]["schemas"][body]["required"]
    assert detail["idempotencyKey"] == "required"
    assert detail["bindingWireContract"]["manual"]["arguments"] == {
        "topic": "bindings"
    }
    assert all("/internal" not in op.path for op in catalog.operations.values())
    assert all(
        not op.path.endswith(":write") for op in catalog.operations.values()
    )
    assert all(
        "/llm-provider" not in op.path
        and "/llm-purpose" not in op.path
        and "/api-keys" not in op.path
        and "/public-" not in op.path
        for op in catalog.operations.values()
    )


def test_handshake_and_transport_guards(
    settings: Settings, sign: SignHeaders
) -> None:
    """验证 MCP 握手协议与鉴权来源等传输层守卫。Args: settings, sign。"""
    app = build_app(settings)
    client = TestClient(app)
    headers = {"Authorization": "Bearer test", **sign()}
    rpc = {
        "jsonrpc": "2.0",
        "method": "initialize",
        "id": 0,
        "params": {"protocolVersion": "2025-06-18"},
    }
    assert client.post(URL, json=rpc).status_code == 401
    assert client.post(URL, json=rpc, headers=sign()).status_code == 401
    assert (
        client.post(
            URL, json=rpc, headers={**headers, "Origin": "null"}
        ).status_code
        == 403
    )
    assert (
        client.post(
            URL,
            json=rpc,
            headers={**headers, "MCP-Protocol-Version": "unknown"},
        ).status_code
        == 400
    )
    assert client.get(URL, headers=headers).status_code == 405
    assert (
        client.get(URL, headers={**headers, "Origin": "null"}).status_code
        == 403
    )
    response = client.post(URL, json=rpc, headers=headers)
    assert "Mcp-Session-Id" not in response.headers
    assert response.json()["result"]["protocolVersion"] == "2025-06-18"
    notify = client.post(
        URL,
        headers=headers,
        json={"jsonrpc": "2.0", "method": "notifications/initialized"},
    )
    assert (notify.status_code, notify.content) == (202, b"")


def test_tool_annotations_and_unknown_methods(
    settings: Settings, sign: SignHeaders
) -> None:
    """验证工具元数据标注与未知方法错误响应。Args: settings, sign。"""
    client = TestClient(build_app(settings))
    headers = {"Authorization": "Bearer test", **sign()}
    rpc = {"jsonrpc": "2.0", "id": 1}
    names = client.post(
        URL, headers=headers, json={**rpc, "method": "tools/list"}
    ).json()["result"]["tools"]
    assert len(names) == 5
    assert {
        t["name"] for t in names if not t["annotations"]["readOnlyHint"]
    } == {"platform_write"}
    for tool in names:
        assert tool["description"]
        props = tool["inputSchema"]["properties"]
        assert all(spec.get("description") for spec in props.values()), tool[
            "name"
        ]
    write_tool = next(t for t in names if t["name"] == "platform_write")
    assert set(write_tool["inputSchema"]["properties"]) == {
        "operation",
        "path",
        "query",
        "body",
        "idempotency_key",
    }
    assert (
        client.post(
            URL, headers=headers, json={**rpc, "method": "unknown"}
        ).json()["error"]["code"]
        == -32601
    )


@pytest.mark.parametrize(
    ("arguments", "message"),
    [
        ({"path": {"project_id": "../internal"}}, "路径参数"),
        ({"path": {"project_id": "a..b"}}, "路径参数"),
        ({"query": {"source_url": "unregistered"}}, "查询参数"),
        ({"body": {"name": "ignored"}}, "不接受 body"),
        ({"idempotency_key": "unsupported"}, "不支持"),
    ],
)
async def test_invalid_inputs_never_leave_the_adapter(
    catalog: Catalog, arguments: dict, message: str
) -> None:
    """验证非法输入在适配器边界被拦截而不向外转发。

    Args: catalog, arguments, message。
    """
    op = catalog.lookup("projects.read_project")
    arguments.setdefault("path", {"project_id": DOC_ID})
    async with httpx.AsyncClient() as client:
        with pytest.raises(ValueError, match=message):
            await request_operation(
                client, op, Execute(operation=op.name, **arguments)
            )


async def test_write_uses_registered_route_and_returns_denial(
    catalog: Catalog,
) -> None:
    """验证写工具仅调用已登记路由并透传拒绝结果。Args: catalog。"""

    def target(request: httpx.Request) -> httpx.Response:
        """模拟下游平台接口并返回拒绝响应。Args: request。"""
        assert request.method == "POST"
        assert request.url == "http://edge/api/v1/platform/dashboard-projects"
        assert request.headers["Idempotency-Key"] == "stable"
        assert request.headers["Authorization"] == "Bearer caller"
        assert request.headers.get("traceparent")
        assert json.loads(request.content) == {"name": "草稿"}
        return httpx.Response(403, json={"code": 40300, "message": "没有权限"})

    async with httpx.AsyncClient(
        base_url="http://edge",
        transport=httpx.MockTransport(target),
        headers={"Authorization": "Bearer caller"},
    ) as client:
        context = ToolContext(catalog, client, asyncio.Semaphore(1))
        args = {
            "operation": "projects.create_project",
            "body": {"name": "草稿"},
        }
        with pytest.raises(ValueError, match="读写工具"):
            await invoke(context, "platform_read", args)
        with pytest.raises(ValueError, match="稳定"):
            await invoke(context, "platform_write", args)
        with pytest.raises(ValueError, match="未登记"):
            await invoke(
                context, "platform_read", {"operation": "auth.list_keys"}
            )
        response = await invoke(
            context, "platform_write", {**args, "idempotency_key": "stable"}
        )
        assert response["isError"]
        assert json.loads(response["content"][0]["text"])["http_status"] == 403


@pytest.mark.parametrize("status", [200, 403, 404])
async def test_preview_requires_current_authorized_document(
    catalog: Catalog, monkeypatch: pytest.MonkeyPatch, status: int
) -> None:
    """验证预览操作仅在文档鉴权通过时触发渲染。

    Args: catalog, monkeypatch, status。
    """
    document = {"id": DOC_ID, "row_version": 8, "nodes": []}

    def read(request: httpx.Request) -> httpx.Response:
        """模拟读取目标大屏文档的响应。Args: request。"""
        assert request.method == "GET"
        assert request.url.path == f"{API_PREFIX}/dashboards/{DOC_ID}"
        return httpx.Response(
            status, json={"data": document if status == 200 else None}
        )

    render = AsyncMock(
        return_value=[{"type": "image", "mimeType": "image/png"}]
    )
    monkeypatch.setattr(tools, "render", render)
    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(read)
    ) as client:
        context = ToolContext(catalog, client, asyncio.Semaphore(1))
        result = await invoke(
            context, "dashboard_preview", {"dashboard_id": DOC_ID}
        )
    assert result["isError"] == (status != 200)
    if status == 200:
        render.assert_awaited_once_with(document, "1080p", "http://edge")
    else:
        render.assert_not_awaited()


def test_invalid_wire_messages_and_discovery_calls(
    settings: Settings, sign: SignHeaders
) -> None:
    """验证非法协议报文错误码与发现工具参数校验。Args: settings, sign。"""
    headers = {"Authorization": "Bearer test", **sign()}
    client = TestClient(build_app(settings), headers=headers)
    response = client.post(
        URL, content=b"not-json", headers={"content-type": "application/json"}
    )
    assert response.json()["error"]["code"] == -32700
    assert client.post(URL, content=b"bad content type").status_code == 415
    assert client.post(URL, json=[]).json()["error"]["code"] == -32600
    assert (
        client.post(URL, json={"jsonrpc": "2.0", "method": "ping"}).status_code
        == 400
    )
    rpc = {"jsonrpc": "2.0", "id": 3}
    assert (
        client.post(URL, json={**rpc, "method": "ping"}).json()["result"] == {}
    )
    call = {**rpc, "method": "tools/call"}
    assert client.post(URL, json=call).json()["error"]["code"] == -32602
    for name, args, has_error in [
        ("platform_discover", {}, False),
        ("platform_discover", {"group": "unknown"}, True),
        ("platform_read", {"unsupported": True}, True),
        (
            "platform_describe",
            {"operation": "design.create_node", "include_output": True},
            False,
        ),
    ]:
        reply = client.post(
            URL, json={**call, "params": {"name": name, "arguments": args}}
        )
        assert reply.json()["result"]["isError"] == has_error


async def test_small_module_index_and_gateway_errors(catalog: Catalog) -> None:
    """验证模块索引精简返回、错误脱敏与预览并发限流。Args: catalog。"""

    def target(request: httpx.Request) -> httpx.Response:
        """模拟模块列表响应与下游异常。Args: request。"""
        if request.url.path.endswith("module-types"):
            return httpx.Response(
                200,
                json={
                    "data": {
                        "modules": [
                            {
                                "type": "header",
                                "display_name": "顶部栏",
                                "category": "layout",
                                "config_schema": [1],
                            }
                        ]
                    }
                },
            )
        return httpx.Response(503, text="internal host details")

    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(target)
    ) as client:
        context = ToolContext(catalog, client, asyncio.Semaphore(1))
        reply = await invoke(
            context, "platform_read", {"operation": "design.list_module_types"}
        )
        assert not reply["isError"]
        assert "config_schema" not in reply["content"][0]["text"]
        denied = await invoke(
            context, "platform_read", {"operation": "design.list_dashboards"}
        )
        assert denied["isError"]
        assert "internal host" not in denied["content"][0]["text"]
        async with context.preview_slots:
            with pytest.raises(ValueError, match="繁忙"):
                await invoke(
                    context, "dashboard_preview", {"dashboard_id": DOC_ID}
                )


async def test_render_returns_browser_bytes_and_saved_version(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证预览渲染返回图像字节、版本信息且隔离敏感环境。Args: monkeypatch。"""
    png = b"\x89PNG\r\n\x1a\nfixture"
    packet = json.dumps({"png": base64.b64encode(png).decode("ascii")}).encode()
    process = AsyncMock()
    process.communicate.return_value = (packet, None)
    process.returncode = 0
    spawn = AsyncMock(return_value=process)
    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    monkeypatch.setenv("PLATFORM_POSTGRES_PASSWORD", "private-fixture")
    content = await preview.render({"row_version": 12}, "4k", "http://edge")
    payload = json.loads(process.communicate.await_args.args[0])
    assert (payload["width"], payload["height"]) == (3840, 2160)
    assert "PLATFORM_POSTGRES_PASSWORD" not in spawn.await_args.kwargs["env"]
    assert len(content) == 2
    assert "12" in content[0]["text"]
    assert content[1]["mimeType"] == "image/png"
    assert base64.b64decode(str(content[1]["data"])) == png
    process.returncode = 1
    with pytest.raises(ValueError, match="渲染失败"):
        await preview.render({"row_version": 13}, "4k", "http://edge")


async def test_render_forwards_sample_values_and_labels_simulated_preview(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证预览渲染透传模拟样本并标注模拟状态。Args: monkeypatch。"""
    packet = json.dumps(
        {
            "png": "iVBORw0KGgo=",
            "visual": {"issues": []},
        }
    ).encode()
    process = AsyncMock()
    process.communicate.return_value = (packet, None)
    process.returncode = 0
    spawn = AsyncMock(return_value=process)
    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    options = preview.Preview.model_validate(
        {
            "dashboard_id": DOC_ID,
            "sample_values": {"src:pump": 1},
        }
    )
    content = await preview.render(
        {"id": DOC_ID, "row_version": 12}, "1080p", "http://edge", options
    )
    payload = json.loads(process.communicate.await_args.args[0])
    assert payload["sampleValues"] == {"src:pump": 1}
    assert "模拟点位样本" in str(content[0]["text"])


def test_all_operations_describe_their_mcp_call(catalog: Catalog) -> None:
    """验证所有登记操作均完整描述对应的 MCP 调用契约。Args: catalog。"""
    guide_keys = {
        "usageGuide",
        "moduleContract",
        "dashboardAppearanceContract",
        "effectAuthoringContract",
        "bindingWireContract",
    }
    for name, op in catalog.operations.items():
        detail_in = catalog.describe(name)
        detail = catalog.describe(name, should_include_output=True)
        call = detail["call"]
        assert call["name"] == op.summary()["tool"]
        assert call["arguments"]["operation"] == name
        assert bool(call["arguments"].get("idempotency_key")) == (
            op.requires_idempotency_key
        )
        params = op.spec.get("parameters", [])
        declares_idem = any(
            param["name"].lower() == "idempotency-key" for param in params
        )
        if op.requires_idempotency_key:
            assert declares_idem
        assert any("\u4e00" <= ch <= "\u9fff" for ch in op.summary_text)
        assert detail["description"], name
        guide = detail.get("usageGuide")
        if isinstance(guide, dict):
            for prerequisite in guide["prerequisites"]:
                assert prerequisite in catalog.operations, (name, prerequisite)
        has_freeform = any(
            isinstance(schema_def, dict)
            and any(
                '"additionalProperties": true' in json.dumps(prop_spec)
                or (
                    prop_spec.get("type") == "object"
                    and not prop_spec.get("properties")
                )
                for prop_spec in (schema_def.get("properties") or {}).values()
            )
            for schema_def in detail_in["components"]["schemas"].values()
        )
        if has_freeform:
            assert guide_keys & set(detail_in), f"{name} 缺少自由 JSON 字段指引"
        assert "responses" in detail
    detail = catalog.describe("design.create_node")
    assert (
        detail["moduleContract"]["read"]["arguments"]["operation"]
        == "design.read_module_type"
    )
    assert (
        catalog.describe("design.update_dashboard")[
            "dashboardAppearanceContract"
        ]["manual"]["arguments"]["topic"]
        == "dashboard_appearance"
    )
    assert (
        catalog.describe("effects.create_model_effect")[
            "effectAuthoringContract"
        ]["manual"]["arguments"]["topic"]
        == "model_effects"
    )
    assert catalog.describe("modeling.find_command")["idempotencyKey"] == (
        "required"
    )
    assert catalog.describe("modeling.deploy_run")["recovery"]["mode"] == (
        "durable_command"
    )
    assert catalog.describe("reports.update_template")["recovery"]["mode"] == (
        "version_guarded"
    )
    assert catalog.describe("reports.import_document")["recovery"]["mode"] == (
        "task_receipt"
    )


def test_design_preview_preserves_reference_aspect_ratio() -> None:
    """验证设计预览尺寸保持原始画布宽高比并限制上限。"""
    assert preview._dimensions(
        {"design_width": 1994, "design_height": 994}, "design"
    ) == (1994, 994)
    assert preview._dimensions(
        {"design_width": 7680, "design_height": 2160}, "design"
    ) == (3840, 1080)


def test_node_update_header_does_not_promise_a_replay(catalog: Catalog) -> None:
    """验证节点更新与布局替换操作声明正确的恢复语义。Args: catalog。"""
    update = catalog.describe("design.update_node")
    assert update["recovery"]["mode"] == "verify_before_retry"
    replace = catalog.describe("design.replace_layout")
    assert replace["recovery"]["mode"] == "version_guarded"


def test_guide_matches_all_registered_modules_and_nested_documents(
    catalog: Catalog,
) -> None:
    """验证模块手册覆盖全部已注册模块及嵌套字段。Args: catalog。"""
    modules = load_module_catalog()
    assert set(catalog.authoring["modules"]) == modules.known_types()
    for spec in modules.modules:
        manifest = spec.model_dump(by_alias=True)
        manifest.update(chrome_keys=[], field_types=[], binding_data_types=[])
        book = module_manual(
            manifest, None, Describe(module_type=spec.type), catalog
        )
        assert isinstance(book, dict)
        assert len(book["fields"]["config_schema"]) == len(spec.config_schema)
        assert {s["key"] for s in book["bindings"]["slots"]} == {
            s.key for s in spec.bindings
        }
        assert (
            book["examples"]["create"]["arguments"]["body"]["module_type"]
            == spec.type
        )
    twin = modules.find("twin-view").model_dump(by_alias=True)
    page = module_manual(
        twin,
        None,
        Describe(module_type="twin-view", field="twin.parts[].id"),
        catalog,
    )
    assert page["parameter"]["type"] == "string"


def test_field_current_and_candidate_leave_other_config_untouched(
    catalog: Catalog,
) -> None:
    """验证字段读取与候选变更不影响无关配置并校验版本。Args: catalog。"""
    modules = load_module_catalog()
    node = {
        "id": DOC_ID,
        "module_type": "category-combo-chart",
        "config_json": {"series": [{"width": 7}], "gridColor": "#123456"},
    }
    doc = {"nodes": [node], "row_version": 8}
    spec = modules.find(node["module_type"]).model_dump(by_alias=True)
    field = module_manual(
        spec, node, Describe(node_id=DOC_ID, field="series[0].width"), catalog
    )
    assert field["configuredValue"] == 7
    batch = EditBatch.model_validate(
        {
            "expected_version": 8,
            "edits": [
                {"node_id": DOC_ID, "set_config": {"gridColor": "#ffffff"}}
            ],
        }
    )
    candidate_doc, changes = candidate(doc, batch, modules)
    assert node["config_json"]["gridColor"] == "#123456"
    assert candidate_doc["nodes"][0]["config_json"]["gridColor"] == "#ffffff"
    assert changes[0]["node_id"] == DOC_ID
    with pytest.raises(ValueError, match="当前版本"):
        candidate(
            doc, batch.model_copy(update={"expected_version": 7}), modules
        )


def test_discovery_and_reference_only_asset_return(catalog: Catalog) -> None:
    """验证语义检索命中范围与资源引用编码返回。Args: catalog。"""
    modules = load_module_catalog()
    catalog.modules = [m.model_dump() for m in modules.modules]
    assert catalog.discover("", "绑点")["operations"]
    assert (
        catalog.discover("", "截图")["tools"][0]["name"] == "dashboard_preview"
    )
    assert any(
        m["module_type"] == "category-combo-chart"
        for m in catalog.discover("", "折线图")["modules"]
    )
    assert catalog.discover("", "修改大屏标题")["modules"]
    effects_hit = catalog.discover("", "特效")
    assert any(
        op["operation"] == "effects.create_model_effect"
        for op in effects_hit["operations"]
    )
    assert any(
        mod["module_type"] == "twin-view" for mod in effects_hit["modules"]
    )
    assert {item["topic"] for item in effects_hit["topics"]} >= {
        "dashboard_appearance",
        "model_effects",
    }
    assert len(catalog.discover("topics", "")["topics"]) == 14
    assert len(catalog.discover("tools", "")["tools"]) == 5
    assert any(
        item["topic"] == "tools"
        for item in catalog.discover("", "怎么用")["topics"]
    )
    for term in (
        "插件",
        "背景",
        "回填",
        "公式库",
        "重算",
        "人工修正",
        "部署",
        "推理",
        "异常检测",
        "空调预测",
        "关机事件",
        "S7",
        "语义向量",
        "报告API连接",
        "接口探测",
        "我是谁",
        "OPCUA",
        "层级图",
        "知识库",
        "运行参数",
        "证书",
        "预览报告",
    ):
        found = catalog.discover("", term)
        assert found["operations"] or found["topics"], term
    assert assets_by_reference("data:image/png;base64,YQ==")[
        "asset_ref"
    ].startswith("sha256:")


@pytest.mark.parametrize(
    ("raw_output", "expected_message"),
    [
        (b"[]", "有效渲染结果"),
        (b'{"error": "\\u8282\\u70b9\\u4e0d\\u53ef\\u89c1"}', "节点不可见"),
        (b'{"png": 123}', "未返回 PNG"),
        (
            json.dumps(
                {"png": base64.b64encode(b"not-a-png").decode("ascii")}
            ).encode(),
            "未返回 PNG",
        ),
    ],
)
async def test_render_unified_json_envelope_rejects_malformed_outputs(
    monkeypatch: pytest.MonkeyPatch,
    raw_output: bytes,
    expected_message: str,
) -> None:
    """验证统一 JSON 渲染协议对非法包体、错误字段与非 PNG 字节均拒绝。

    Args: monkeypatch, raw_output, expected_message。
    """
    process = AsyncMock()
    process.communicate.return_value = (raw_output, None)
    process.returncode = 0
    monkeypatch.setattr(
        asyncio, "create_subprocess_exec", AsyncMock(return_value=process)
    )
    with pytest.raises(ValueError, match=expected_message):
        await preview.render({"row_version": 12}, "1080p", "http://edge")


def test_mcp_post_route_declares_single_require_guard_and_caller_dep() -> None:
    """验证 POST /mcp 仅挂一次路由级鉴权依赖且参数直接复用 get_caller。"""
    post_route = next(
        route
        for route in mcp_api.router.routes
        if getattr(route, "path", "") == URL
        and "POST" in (getattr(route, "methods", None) or set())
    )
    deps = list(post_route.dependant.dependencies)
    require_deps = [
        dep for dep in deps if hasattr(dep.call, REQUIRED_CODES_ATTR)
    ]
    caller_deps = [dep for dep in deps if dep.call is get_caller]
    assert len(require_deps) == 1
    assert len(caller_deps) == 1


async def test_legacy_validation_compatibility_branch_preserved(
    catalog: Catalog,
) -> None:
    """验证外部客户端通过 platform_write 调用只读校验接口的兼容分支保留。

    Args: catalog。
    """

    def target(_request: httpx.Request) -> httpx.Response:
        """返回模拟校验通过响应。Args: _request。"""
        return httpx.Response(200, json={"data": {"valid": True}})

    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(target)
    ) as client:
        context = ToolContext(catalog, client, asyncio.Semaphore(1))
        reply = await invoke(
            context,
            "platform_write",
            {
                "operation": "reports.validate",
                "body": {"doc_json": {}, "sources": [], "metrics": []},
            },
        )
    assert reply["isError"] is False
