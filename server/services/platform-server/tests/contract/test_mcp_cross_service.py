"""验证平台 MCP 补全路由、同网关跨服务契约、专题准确性与模块示例合法性。"""

import json
import re
from pathlib import Path
from typing import Any, cast

import pytest

from lib.errors import ValidationFailed
from platform_server.apps.dashboard.schemas.node_edits import NodeEdit
from platform_server.apps.dashboard.services.edit_values import check_edit
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.mcp.catalog import Catalog
from platform_server.apps.mcp.manual import Describe, module_manual
from platform_server.apps.mcp.topics import TOPIC_SUMMARIES, topic_manual

SERVICES_DIR = Path(__file__).resolve().parents[3]  # 所有后端服务根目录
PLATFORM_SCHEMA = SERVICES_DIR / "platform-server" / "openapi.json"  # 平台契约
EXTERNAL_SCHEMA_PATHS: dict[str, Path] = {  # 同网关跨服务契约文件路径
    "opcua": SERVICES_DIR / "opcua-server" / "openapi.json",
    "hierarchy": SERVICES_DIR / "hierarchy-server" / "openapi.json",
    "knowledge": SERVICES_DIR / "ai-server" / "knowledge" / "openapi.json",
    "assistant": SERVICES_DIR / "ai-server" / "assistant" / "openapi.json",
}


@pytest.fixture(scope="module")
def full_catalog() -> Catalog:
    """构建含平台与全部 4 个同网关服务的完整 MCP 操作目录。"""
    extra = {
        name: json.loads(path.read_text(encoding="utf-8"))
        for name, path in EXTERNAL_SCHEMA_PATHS.items()
    }
    return Catalog(
        json.loads(PLATFORM_SCHEMA.read_text(encoding="utf-8")),
        extra_schemas=extra,
    )


def test_newly_registered_platform_operations_and_recoveries(
    full_catalog: Catalog,
) -> None:
    """验证平台新增的 22 条业务接口均已登记且恢复模式准确。

    Args: full_catalog。
    """
    expected_ops = {
        "collection.read_point_embeddings": ("platform_read", "read"),
        "collection.rebuild_point_embeddings": (
            "platform_write",
            "cached_receipt",
        ),
        "equipment.list_shutdown_batches": ("platform_read", "read"),
        "equipment.rebuild_shutdown_batches": (
            "platform_write",
            "cached_receipt",
        ),
        "equipment.list_shutdown_episodes": ("platform_read", "read"),
        "equipment.put_shutdown_exclusion": (
            "platform_write",
            "verify_before_retry",
        ),
        "equipment.delete_shutdown_exclusion": (
            "platform_write",
            "verify_before_retry",
        ),
        "equipment.get_shutdown_prediction_summary": ("platform_read", "read"),
        "equipment.list_shutdown_prediction_backfills": (
            "platform_read",
            "read",
        ),
        "equipment.backfill_shutdown_predictions": (
            "platform_write",
            "cached_receipt",
        ),
        "equipment.get_startup_prediction_summary": ("platform_read", "read"),
        "equipment.list_startup_prediction_backfills": (
            "platform_read",
            "read",
        ),
        "equipment.backfill_startup_predictions": (
            "platform_write",
            "cached_receipt",
        ),
        "effects.delete_plugin": ("platform_write", "verify_before_retry"),
        "effects.list_plugin_references": ("platform_read", "read"),
        "effects.upload_plugin_thumbnail": (
            "platform_write",
            "verify_before_retry",
        ),
        "reports.list_api_connections": ("platform_read", "read"),
        "reports.create_api_connection": ("platform_write", "cached_receipt"),
        "reports.update_api_connection": ("platform_write", "version_guarded"),
        "reports.delete_api_connection": (
            "platform_write",
            "verify_before_retry",
        ),
        "reports.probe_api_source": ("platform_read", "read"),
        "reports.read_latest_render": ("platform_read", "read"),
    }
    for name, (tool_name, rec_mode) in expected_ops.items():
        detail = full_catalog.describe(name)
        assert detail["tool"] == tool_name, name
        recovery = cast(dict[str, object], detail["recovery"])
        assert recovery["mode"] == rec_mode, name


def test_cross_service_operations_contracts_and_isolation(
    full_catalog: Catalog,
) -> None:
    """验证 4 个跨服务全部登记操作的契约、权限组、命名空间隔离与安全边界。

    Args: full_catalog。
    """
    assert full_catalog.service_status == {
        "platform": "loaded",
        "opcua": "loaded",
        "hierarchy": "loaded",
        "knowledge": "loaded",
        "assistant": "loaded",
    }
    assert all(
        "collect-points/{point_id}:write" not in op.path
        for op in full_catalog.operations.values()
    )
    opcua_write = full_catalog.describe("opcua.write_node_value")
    assert opcua_write["idempotencyKey"] == "required"
    assert cast(dict[str, object], opcua_write["authorization"])[
        "serviceGuards"
    ] == [{"codes": ["opcua:operate"], "mode": "all"}]

    hierarchy_save = full_catalog.describe("hierarchy.save_project")
    assert cast(dict[str, object], hierarchy_save["recovery"])["mode"] == (
        "version_guarded"
    )
    assert (
        "HierarchySave"
        in cast(dict[str, Any], hierarchy_save["components"])["schemas"]
    )

    knowledge_search = full_catalog.describe("knowledge.search_base")
    assert knowledge_search["tool"] == "platform_read"
    assistant_prop = full_catalog.describe(
        "assistant.generate_workflow_proposal"
    )
    assert assistant_prop["tool"] == "platform_read"

    for name, op in full_catalog.operations.items():
        if op.service == "platform":
            continue
        detail = full_catalog.describe(name, should_include_output=True)
        assert detail["service"] == op.service
        assert any("\u4e00" <= ch <= "\u9fff" for ch in op.summary_text), name
        guards = cast(dict[str, object], detail["authorization"])[
            "serviceGuards"
        ]
        assert guards, name
        guide = detail.get("usageGuide")
        if isinstance(guide, dict):
            for prerequisite in cast(list[str], guide["prerequisites"]):
                assert prerequisite in full_catalog.operations, (
                    name,
                    prerequisite,
                )


def test_all_dashboard_modules_provide_valid_examples_and_guides(
    full_catalog: Catalog,
) -> None:
    """验证全部 25 个大屏模块均有合法创建示例且通过节点编辑校验。

    Args: full_catalog。
    """
    modules = load_module_catalog()
    for spec in modules.modules:
        manifest = spec.model_dump(by_alias=True)
        manifest.update(chrome_keys=[], field_types=[], binding_data_types=[])
        book = cast(
            dict[str, Any],
            module_manual(
                manifest, None, Describe(module_type=spec.type), full_catalog
            ),
        )
        config = book["examples"]["create"]["arguments"]["body"]["config_json"]
        assert isinstance(config, dict), spec.type
        assert config, spec.type
        check_edit(
            NodeEdit.model_validate(
                {
                    "node_id": "891d0394-e0b2-41f1-b4a1-a65ba88bcfe4",
                    "set_config": config,
                }
            ),
            spec.type,
            modules,
        )
        if spec.bindings:
            assert book["bindings"]["slotIndexRule"] is not None, spec.type


def test_report_template_field_type_rejects_non_string() -> None:
    """验证 report-view 的 report-template 字段拒绝非字符串输入。"""
    modules = load_module_catalog()
    with pytest.raises(ValidationFailed) as exc_info:
        check_edit(
            NodeEdit.model_validate(
                {
                    "node_id": "891d0394-e0b2-41f1-b4a1-a65ba88bcfe4",
                    "set_config": {"templateCode": 123},
                }
            ),
            "report-view",
            modules,
        )
    assert exc_info.value.details[0].field == "set_config.templateCode"
    assert exc_info.value.details[0].message == "需要字符串"


def test_topic_manuals_match_actual_backend_field_names(
    full_catalog: Catalog,
) -> None:
    """验证报告与建模专题手册中的关键字段名与后端实现一致。

    Args: full_catalog。
    """
    reports = topic_manual("reports", full_catalog.authoring)
    doc_nodes = cast(dict[str, Any], reports["documentNodes"])
    biz = cast(dict[str, Any], doc_nodes["businessNodes"])
    assert "expr" in biz["metricRef"]["requiredAttrs"]
    assert "expr" in biz["condText"]["requiredAttrs"]
    assert "collect" in cast(dict[str, Any], reports["dataSources"])

    modeling = topic_manual("modeling", full_catalog.authoring)
    serialized = json.dumps(modeling, ensure_ascii=False)
    assert "config_schema" in serialized
    assert "params_schema" not in serialized

    knowledge = topic_manual("knowledge", full_catalog.authoring)
    knowledge_text = json.dumps(knowledge, ensure_ascii=False)
    assert "naive" in knowledge_text
    assert "agentic" in knowledge_text
    assert "PlatformSourceConfig" in knowledge_text


def test_all_manuals_and_guides_reference_only_registered_operations(
    full_catalog: Catalog,
) -> None:
    """验证全部 14 份专题手册与 395 个操作指引均无失效操作名引用。

    Args: full_catalog。
    """
    overview = full_catalog.discover("", "")
    groups = cast(list[str], overview["groups"])
    pattern = re.compile(
        r"\b(" + "|".join(sorted(groups)) + r")\.([a-z][a-z0-9_]+)\b"
    )
    for topic_name in TOPIC_SUMMARIES:
        text = json.dumps(
            topic_manual(
                topic_name,
                full_catalog.authoring,
                service_status=full_catalog.service_status,
            ),
            ensure_ascii=False,
        )
        for group_name, action in pattern.findall(text):
            assert f"{group_name}.{action}" in full_catalog.operations, (
                topic_name,
                f"{group_name}.{action}",
            )
    for name in full_catalog.operations:
        detail = full_catalog.describe(name)
        guide = detail.get("usageGuide")
        if guide is None:
            continue
        text = json.dumps(guide, ensure_ascii=False)
        for group_name, action in pattern.findall(text):
            assert f"{group_name}.{action}" in full_catalog.operations, (
                name,
                f"{group_name}.{action}",
            )


def test_external_permission_guards_and_multi_token_search(
    full_catalog: Catalog,
) -> None:
    """验证跨服务精确权限码与多词/自然中文搜索全部命中。

    Args: full_catalog。
    """
    sync_auth = cast(
        dict[str, Any],
        full_catalog.describe("knowledge.sync_source")["authorization"],
    )
    assert sync_auth["serviceGuards"] == [
        {"codes": ["knowledge:write"], "mode": "all"}
    ]
    params_auth = cast(
        dict[str, Any],
        full_catalog.describe("assistant.list_runtime_params")["authorization"],
    )
    assert params_auth["serviceGuards"] == [
        {"codes": ["assistant:manage"], "mode": "all"}
    ]

    full_catalog.modules = [
        module.model_dump(
            include={
                "type",
                "display_name",
                "description",
                "keywords",
                "category",
            }
        )
        for module in load_module_catalog().modules
    ]
    queries = (
        "西门子 S7",
        "语义搜索",
        "向量重建",
        "空调关机",
        "预测回填",
        "历史对比",
        "上位机证书",
        "知识库上传",
        "探针",
        "3D 模型特效",
        "2D 孪生",
        "大屏绑定",
        "数据卡片",
        "权限",
    )
    for query in queries:
        found = full_catalog.discover("", query)
        total = (
            len(cast(list[object], found["operations"]))
            + len(cast(list[object], found["modules"]))
            + len(cast(list[object], found["tools"]))
            + len(cast(list[object], found["topics"]))
        )
        assert total > 0, query
