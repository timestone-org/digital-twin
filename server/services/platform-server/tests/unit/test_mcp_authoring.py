"""覆盖节点读侧样本、候选与正式状态的边界。"""

import asyncio
import json
from pathlib import Path
from unittest.mock import AsyncMock

import httpx
import pytest

from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.mcp import tools
from platform_server.apps.mcp.binding_status import probe_node
from platform_server.apps.mcp.catalog import Catalog
from platform_server.apps.mcp.feedback import InputIssue
from platform_server.apps.mcp.gateway import Execute
from platform_server.apps.mcp.manual import Describe, module_manual
from platform_server.apps.mcp.outline import select_nodes
from platform_server.apps.mcp.tools import ToolContext, invoke

# 平台 OpenAPI 模式文件路径
_SCHEMAS = Path(__file__).resolve().parents[2] / "openapi.json"


@pytest.mark.parametrize(
    ("status", "data", "expected"),
    [
        (200, None, "no_sample"),
        (403, None, "permission_denied"),
        (503, None, "source_unavailable"),
        (
            200,
            {"ts": "2026-12-07T00:00:00Z", "quality": "ok", "value": 0},
            "sample_available",
        ),
    ],
)
async def test_point_probe_distinguishes_access_from_missing_sample(
    status: int, data: object, expected: str
) -> None:
    """验证点位探测区分访问异常与缺失样本。Args: status, data, expected。"""
    cat = Catalog(json.loads(_SCHEMAS.read_text()))

    def serve(request: httpx.Request) -> httpx.Response:
        """返回预设的点位最新值响应。Args: request。"""
        assert request.url.path.endswith("/point-histories/latest")
        return httpx.Response(status, json={"data": data})

    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(serve)
    ) as client:
        info = await probe_node(
            cat,
            client,
            {
                "bindings": [
                    {
                        "source_kind": "opcua",
                        "field_key": "value",
                        "node_key": "src:t",
                    }
                ]
            },
        )
    assert info["slots"][0]["state"] == expected


@pytest.mark.parametrize(
    ("code", "expected"),
    [
        ("ds:meters:kw", "sample_available"),
        ("ds:unknown:kw", "table_not_resolved"),
        ("bad", "invalid_dataset_key"),
    ],
)
async def test_dataset_probe_uses_the_matched_table(
    code: str, expected: str
) -> None:
    """验证数据集探测按匹配数据表返回状态。Args: code, expected。"""
    cat = Catalog(json.loads(_SCHEMAS.read_text()))

    def serve(request: httpx.Request) -> httpx.Response:
        """返回批量台账最新值响应。Args: request。"""
        assert request.url.path.endswith("/dataset-tables:batch-latest")
        codes = json.loads(request.content)["codes"]
        items = [
            (
                {
                    "code": "meters",
                    "ts": "2026-12-07T00:00:00Z",
                    "values": {},
                    "computed": {"kw": 0},
                    "column_keys": ["kw"],
                    "is_missing": False,
                }
                if item == "meters"
                else {"code": item, "is_missing": True}
            )
            for item in codes
        ]
        return httpx.Response(200, json={"data": {"items": items}})

    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(serve)
    ) as client:
        info = await probe_node(
            cat,
            client,
            {
                "bindings": [
                    {
                        "source_kind": "dataset",
                        "field_key": "power",
                        "detail_json": {"dataset_key": code},
                    }
                ]
            },
        )
    assert info["slots"][0]["state"] == expected


def test_outline_places_children_relative_to_parent_and_preserves_total() -> (
    None
):
    """验证节点大纲按父节点定位子节点并保留节点总数。"""
    parent = {
        "id": "p",
        "parent_id": None,
        "module_type": "container",
        "client_key": "panel",
        "x": 650,
        "y": 350,
        "w": 350,
        "h": 250,
    }
    child = {
        "id": "c",
        "parent_id": "p",
        "module_type": "chart",
        "client_key": "g",
        "x": 0,
        "y": 0,
        "w": 10,
        "h": 10,
    }
    doc = {"design_width": 1000, "design_height": 600, "nodes": [parent, child]}
    result = select_nodes(
        doc,
        Execute(
            operation="design.read_node_outline",
            region="bottom-right",
            module_type="chart",
        ),
    )
    assert result["nodes"] == [child]
    assert result["total_nodes"] == 2


def test_common_appearance_and_indexed_missing_fields() -> None:
    """验证通用外观属性读取及数组索引缺失字段处理。"""
    cat = Catalog(json.loads(_SCHEMAS.read_text()))
    module = load_module_catalog()
    spec = module.find("category-combo-chart").model_dump(by_alias=True)
    spec["chrome_keys"] = [x.model_dump() for x in module.chrome_keys]
    node = {
        "id": "test",
        "config_json": {"series": [{"width": 3}], "__cardStyle": {"bg": "red"}},
    }

    def field(path):
        """查询指定字段路径的模块手册。Args: path。"""
        return module_manual(
            spec, node, Describe(module_type=spec["type"], field=path), cat
        )

    assert field("__cardStyle.bg")["configuredValue"] == "red"
    assert field("series[9].width")["configuredValue"] == {"is_set": False}
    assert field("series[].width")["configuredValue"] == [3]
    with pytest.raises(InputIssue):
        field("series[].notAProperty")


def _guide_transport(identifier: str) -> httpx.MockTransport:
    """构造手册与节点大纲测试用模拟传输。Args: identifier。"""
    modules = load_module_catalog()
    node = {
        "id": identifier,
        "parent_id": None,
        "module_type": "text-block",
        "client_key": "label",
        "x": 8,
        "y": 5,
        "w": 30,
        "h": 10,
        "config_json": {"text": "可读"},
    }
    spec = modules.find("text-block").model_dump(by_alias=True)

    def edge(request: httpx.Request) -> httpx.Response:
        """按请求路径返回大纲、节点或模块规格。Args: request。"""
        if request.url.path.endswith("/node-outlines"):
            data = {
                "row_version": 4,
                "nodes": [
                    {k: v for k, v in node.items() if k != "config_json"}
                ],
                "design_width": 100,
                "design_height": 100,
            }
        elif request.url.path.endswith(identifier):
            data = node
        else:
            data = spec
        return httpx.Response(200, json={"data": data})

    return httpx.MockTransport(edge)


async def test_wire_guide_and_outline_select_only_requested_fields() -> None:
    """验证节点大纲与字段手册仅返回请求所需字段。"""
    catalog = Catalog(json.loads(_SCHEMAS.read_text()))
    modules = load_module_catalog()
    identifier = "891d0394-e0b2-41f1-b4a1-a65ba88bcfe4"
    async with httpx.AsyncClient(
        base_url="http://edge", transport=_guide_transport(identifier)
    ) as client:
        context = ToolContext(catalog, client, asyncio.Semaphore(1), modules)
        response = await invoke(
            context,
            "platform_read",
            {
                "operation": "design.list_nodes",
                "view": "outline",
                "query": {"dashboard_id": identifier},
            },
        )
        assert (
            "config_json"
            not in json.loads(response["content"][0]["text"])["nodes"][0]
        )
        response = await invoke(
            context,
            "platform_describe",
            {"node_id": identifier, "field": "text"},
        )
        assert (
            json.loads(response["content"][0]["text"])["configuredValue"]
            == "可读"
        )
        with pytest.raises(InputIssue, match="view=outline"):
            await invoke(
                context,
                "platform_read",
                {
                    "operation": "design.list_nodes",
                    "region": "top-left",
                    "query": {"dashboard_id": identifier},
                },
            )


def _candidate_arguments(identifier: str) -> dict[str, object]:
    """构造候选预览调用参数。Args: identifier。"""
    return {
        "dashboard_id": identifier,
        "focus_node_id": identifier,
        "probe_bindings": True,
        "diagnostics": True,
        "changes": {
            "expected_version": 4,
            "edits": [{"node_id": identifier, "set_config": {"text": "新"}}],
        },
    }


async def test_rendered_candidate_attaches_diff_and_inspection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证候选渲染附带变更差异与绑定检查结果。Args: monkeypatch。"""
    catalog = Catalog(json.loads(_SCHEMAS.read_text()))
    identifier = "891d0394-e0b2-41f1-b4a1-a65ba88bcfe4"
    doc = {
        "row_version": 4,
        "nodes": [
            {
                "id": identifier,
                "module_type": "text-block",
                "bindings": [],
                "config_json": {"text": "旧"},
            }
        ],
    }

    def edge(_request: httpx.Request) -> httpx.Response:
        """返回测试大屏文档响应。Args: _request。"""
        return httpx.Response(200, json={"data": doc})

    render = AsyncMock(
        return_value=[
            {"type": "text", "text": "candidate"},
            {"type": "image"},
            {"type": "text", "text": '{"issues":[]}'},
        ]
    )
    monkeypatch.setattr(tools, "render", render)
    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(edge)
    ) as client:
        context = ToolContext(
            catalog, client, asyncio.Semaphore(1), load_module_catalog()
        )
        reply = await invoke(
            context, "dashboard_preview", _candidate_arguments(identifier)
        )
    assert not reply["structuredContent"]["persisted"]
    assert (
        reply["structuredContent"]["diff"][0]["changes"]["config_json.text"][
            "before"
        ]
        == "旧"
    )
    assert reply["structuredContent"]["binding_status"]["binding_count"] == 0
    assert doc["nodes"][0]["config_json"]["text"] == "旧"


async def test_archive_probe_reads_detail_and_isolates_missing_key() -> None:
    """验证归档探测读取详情键并隔离缺失键槽位。"""
    catalog = Catalog(json.loads(_SCHEMAS.read_text()))

    def edge(request: httpx.Request) -> httpx.Response:
        """校验节点键并返回归档样本。Args: request。"""
        assert request.url.params["node_key"] == "src:meter"
        return httpx.Response(200, json={"data": {"value": 0}})

    archive = {"source_kind": "archive", "node_key": None, "field_key": "a"}
    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(edge)
    ) as client:
        info = await probe_node(
            catalog,
            client,
            {
                "bindings": [
                    {**archive, "detail_json": {"node_key": "src:meter"}},
                    {**archive, "field_key": "b"},
                ]
            },
        )
    assert [slot["state"] for slot in info["slots"]] == [
        "sample_available",
        "invalid_node_key",
    ]


async def test_timeout_in_optional_probe_preserves_preview_and_prior_slots(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证可选探测超时时保留预览图像与已完成槽位。Args: monkeypatch。"""
    identifier = "891d0394-e0b2-41f1-b4a1-a65ba88bcfe4"
    node = {
        "id": identifier,
        "module_type": "text-block",
        "config_json": {},
        "bindings": [
            {"field_key": "a", "source_kind": "static"},
            {"field_key": "b", "source_kind": "opcua", "node_key": "src:b"},
        ],
    }

    def edge(request: httpx.Request) -> httpx.Response:
        """模拟点位探测超时并正常返回大屏文档。Args: request。"""
        if request.url.path.endswith("/point-histories/latest"):
            raise httpx.ReadTimeout("slow archive")
        return httpx.Response(
            200, json={"data": {"row_version": 4, "nodes": [node]}}
        )

    monkeypatch.setattr(
        tools,
        "render",
        AsyncMock(
            return_value=[
                {"type": "image"},
                {"type": "text", "text": "{}"},
            ]
        ),
    )
    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(edge)
    ) as client:
        context = ToolContext(
            Catalog(json.loads(_SCHEMAS.read_text())),
            client,
            asyncio.Semaphore(1),
            load_module_catalog(),
        )
        reply = await invoke(
            context, "dashboard_preview", _candidate_arguments(identifier)
        )
    assert reply["content"][0]["type"] == "image"
    status = reply["structuredContent"]["binding_status"]
    assert status["truncated"]
    assert status["slots"] == [{"slot": "a", "state": "static_value"}]


def test_binding_manual_uses_wire_snake_case_detail_json() -> None:
    """验证绑定手册使用 snake_case 字段描述绑定详情。"""
    catalog = Catalog(json.loads(_SCHEMAS.read_text()))
    modules = load_module_catalog()
    spec = modules.find("trend-chart").model_dump(by_alias=True)
    spec.update(chrome_keys=[], field_types=[], binding_data_types=[])
    manual = module_manual(
        spec,
        None,
        Describe(module_type="trend-chart", section="bindings"),
        catalog,
    )
    example_detail = manual["bindings"]["example"]["arguments"]["body"][
        "detail_json"
    ]
    assert example_detail == {
        "node_key": "<真实 node_key>",
        "range": {"last_window": "1h"},
    }
    defs = manual["bindings"]["documents"]["bindingDetail"]["$defs"]
    assert "node_key" in defs["ArchiveBindingDetail"]["properties"]
    assert "nodeKey" not in defs["ArchiveBindingDetail"]["properties"]
    assert "dataset_key" in defs["DatasetBindingDetail"]["properties"]
    assert {"from_ms", "to_ms", "last_window", "limit"} <= set(
        defs["HistoryTimeRange"]["properties"]
    )
    compute_props = manual["bindings"]["documents"]["compute"]["$defs"][
        "ComputeSpec"
    ]["properties"]
    assert "invalidWire" not in compute_props
    assert "preservedWire" not in compute_props


def test_twin_view_advanced_manual_includes_model_effect_workflow() -> None:
    """验证孪生视图高级手册包含模型效果工作流指引。"""
    catalog = Catalog(json.loads(_SCHEMAS.read_text()))
    modules = load_module_catalog()
    spec = modules.find("twin-view").model_dump(by_alias=True)
    spec.update(chrome_keys=[], field_types=[], binding_data_types=[])
    manual = module_manual(
        spec,
        None,
        Describe(module_type="twin-view", section="advanced"),
        catalog,
    )
    workflow = manual["advanced"]["modelEffectWorkflow"]
    assert workflow["topicManual"] == {
        "name": "platform_describe",
        "arguments": {"topic": "model_effects"},
    }
    assert any("modelEffectValues" in step for step in workflow["steps"])


@pytest.mark.parametrize(
    ("topic", "expected_key"),
    [
        ("tools", "tools"),
        ("caller", "serviceStatus"),
        ("collection", "protocols"),
        ("ledger", "formulas"),
        ("equipment", "startupAndShutdownEvents"),
        ("modeling", "graphAndConfigDiscovery"),
        ("reports", "documentNodes"),
        ("dashboard_appearance", "backgrounds"),
        ("model_effects", "v2ModelEffectExample"),
        ("bindings", "moduleSlotIndexQuickRef"),
        ("opcua", "addressSpaceAndNodes"),
        ("hierarchy", "documentRules"),
        ("knowledge", "knowledgeBasesAndDocuments"),
        ("workflows", "blueprints"),
    ],
)
async def test_topic_manuals_return_live_configuration_guides(
    topic: str, expected_key: str
) -> None:
    """验证主题手册返回对应配置指南。Args: topic, expected_key。"""
    catalog = Catalog(json.loads(_SCHEMAS.read_text()))
    async with httpx.AsyncClient(base_url="http://edge") as client:
        context = ToolContext(catalog, client, asyncio.Semaphore(1))
        reply = await invoke(context, "platform_describe", {"topic": topic})
    assert not reply["isError"]
    body = json.loads(reply["content"][0]["text"])
    assert body["topic"] == topic
    assert body[expected_key]
    if topic == "tools":
        assert set(body["tools"]) == {
            "platform_discover",
            "platform_describe",
            "platform_read",
            "platform_write",
            "dashboard_preview",
        }


def test_describe_rejects_section_or_field_for_topic() -> None:
    """验证主题查询拒绝混用章节、字段或操作参数。"""
    with pytest.raises(ValueError, match="模块或节点手册"):
        Describe(topic="model_effects", section="fields")
    with pytest.raises(ValueError, match="必须且只能指定一项"):
        Describe(topic="model_effects", operation="effects.list_plugins")


async def test_durable_command_pending_and_iso_path_forwarding() -> None:
    """验证持久命令处理中状态返回及时间路径转发。"""
    catalog = Catalog(json.loads(_SCHEMAS.read_text()))
    seen: list[tuple[str, str, str | None]] = []

    def edge(request: httpx.Request) -> httpx.Response:
        """记录请求并返回部署处理中或成功响应。Args: request。"""
        seen.append(
            (
                request.method,
                request.url.path,
                request.headers.get("Idempotency-Key"),
            )
        )
        if request.url.path.endswith(":deploy"):
            return httpx.Response(
                409,
                json={"code": 40910, "message": "命令处理中"},
                headers={"Modeling-Command-Id": "cmd-uuid-1"},
            )
        return httpx.Response(200, json={"data": {"status": "ok"}})

    target_id = "891d0394-e0b2-41f1-b4a1-a65ba88bcfe4"
    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(edge)
    ) as client:
        context = ToolContext(catalog, client, asyncio.Semaphore(1))
        pending = await invoke(
            context,
            "platform_write",
            {
                "operation": "modeling.deploy_run",
                "path": {"run_id": target_id},
                "idempotency_key": "deploy-key-1",
                "body": {"code": "m1", "name": "M1"},
            },
        )
        assert pending["isError"]
        assert (
            pending["structuredContent"]["error"]["command_id"] == "cmd-uuid-1"
        )
        assert (
            json.loads(pending["content"][0]["text"])["command_id"]
            == "cmd-uuid-1"
        )
        with pytest.raises(InputIssue, match="idempotency_key"):
            await invoke(
                context,
                "platform_read",
                {
                    "operation": "modeling.find_command",
                    "query": {"operation": "deploy_run"},
                },
            )
        found = await invoke(
            context,
            "platform_read",
            {
                "operation": "modeling.find_command",
                "query": {"operation": "deploy_run", "resource_id": target_id},
                "idempotency_key": "deploy-key-1",
            },
        )
        assert not found["isError"]
        excl = await invoke(
            context,
            "platform_write",
            {
                "operation": "equipment.put_startup_exclusion",
                "path": {
                    "room_id": target_id,
                    "started_at": "2026-12-01T08:00:00+08:00",
                },
                "body": {"reason": "检修"},
            },
        )
        assert not excl["isError"]
    assert seen[-1][1].endswith("/startup-exclusions/2026-12-01T08:00:00+08:00")
    assert seen[1][2] == "deploy-key-1"


def _preview_bool_doc(node_id: str) -> dict[str, object]:
    """构造含布尔状态项的预览测试文档。Args: node_id。"""
    item = {
        "valueKind": "boolean",
        "trueText": "▶ 运行",
        "falseText": "■ 停机",
    }
    return {
        "id": node_id,
        "row_version": 5,
        "nodes": [
            {
                "id": node_id,
                "module_type": "info-card",
                "bindings": [],
                "config_json": {"items": [item]},
            }
        ],
    }


async def test_preview_supports_patch_config_and_sample_values(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证预览支持配置补丁与样本值注入且不修改原文档。Args: monkeypatch。"""
    catalog = Catalog(json.loads(_SCHEMAS.read_text()))
    modules = load_module_catalog()
    node_id = "891d0394-e0b2-41f1-b4a1-a65ba88bcfe4"
    doc = _preview_bool_doc(node_id)

    def edge(_request: httpx.Request) -> httpx.Response:
        """返回预设的预览测试文档。Args: _request。"""
        return httpx.Response(200, json={"data": doc})

    render_mock = AsyncMock(
        return_value=[
            {"type": "text", "text": "preview"},
            {"type": "image"},
            {"type": "text", "text": '{"issues":[]}'},
        ]
    )
    monkeypatch.setattr(tools, "render", render_mock)
    patch = {
        "items[0].color": "var(--state-success)",
        "items[0].falseText": "已停机",
    }
    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(edge)
    ) as client:
        context = ToolContext(catalog, client, asyncio.Semaphore(1), modules)
        reply = await invoke(
            context,
            "dashboard_preview",
            {
                "dashboard_id": node_id,
                "changes": {
                    "expected_version": 5,
                    "edits": [{"node_id": node_id, "patch_config": patch}],
                },
                "sample_values": {"src:run": 1, "src:stop": 0},
            },
        )
    assert not reply["isError"]
    structured = reply["structuredContent"]
    assert structured["sample_value_count"] == 2
    diff = structured["diff"][0]["changes"]
    assert diff["config_json.items[0].color"]["after"] == (
        "var(--state-success)"
    )
    rendered_item = render_mock.await_args.args[0]["nodes"][0]["config_json"][
        "items"
    ][0]
    assert rendered_item["color"] == "var(--state-success)"
    assert rendered_item["falseText"] == "已停机"
    assert rendered_item["trueText"] == "▶ 运行"
    nodes = doc["nodes"]
    assert isinstance(nodes, list)
    assert nodes[0]["config_json"]["items"][0].get("color") is None


def test_preview_sample_values_validation() -> None:
    """验证预览样本值的空白键与数量上限校验。"""
    with pytest.raises(ValueError, match="点位键不能为空"):
        tools.Preview.model_validate(
            {
                "dashboard_id": "891d0394-e0b2-41f1-b4a1-a65ba88bcfe4",
                "sample_values": {"   ": 1},
            }
        )
    with pytest.raises(ValueError, match="最多提供 500 项"):
        tools.Preview.model_validate(
            {
                "dashboard_id": "891d0394-e0b2-41f1-b4a1-a65ba88bcfe4",
                "sample_values": {f"src:p{i}": i for i in range(501)},
            }
        )
