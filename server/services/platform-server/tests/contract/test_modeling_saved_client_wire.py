"""已部署模型的批量调用与旧图编辑协议。"""

import json
import uuid
from datetime import UTC, datetime
from pathlib import Path

import pytest
from unit.modeling_fakes import linear_graph
from unit.test_modeling_transfer import document

from lib.errors.base import FieldError
from lib.errors.payload import error_payload
from platform_server.apps.modeling.api.canvas_format import canvas_ok
from platform_server.apps.modeling.canvas_protocol import canvas_format
from platform_server.apps.modeling.operators import registry
from platform_server.apps.modeling.schemas.deployment import (
    OpenModelInfoOut,
    OpenModelPredictOut,
)
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.schemas.operator import (
    CanvasOperatorOut,
    OperatorOut,
)
from platform_server.apps.modeling.schemas.pipeline import (
    PipelineOut,
    PipelineUpdateIn,
)
from platform_server.apps.modeling.schemas.transfer import (
    PipelineTransferDocument,
)
from platform_server.apps.modeling.services.graph_revision import (
    draft_computation_key,
    revision_of,
)
from platform_server.apps.modeling.services.pipeline_transfer import (
    inspect_document,
)

SPEC = Path(__file__).resolve().parents[2] / "openapi.json"  # 开放接口契约文档


@pytest.mark.parametrize(
    ("action", "method", "schema", "fields"),
    [
        (
            "",
            "get",
            "OpenModelSignatureOut",
            {
                "task",
                "data_period",
                "invoke_url",
                "timestamp_key",
                "inputs",
                "output",
                "derived",
                "format_version",
                "requires_timestamp",
            },
        ),
        (
            ":predict",
            "post",
            "OpenModelPredictOut",
            {"model", "predictions", "warnings"},
        ),
        (
            ":detect",
            "post",
            "OpenModelDetectOut",
            {"model", "results", "warnings"},
        ),
        (":calculate", "post", "OpenModelCalculateOut", {"model", "results"}),
    ],
)
def test_deployed_model_routes_keep_the_public_envelope(
    action: str, method: str, schema: str, fields: set[str]
) -> None:
    """验证已部署模型公开接口保持统一信封与请求体契约。

    Args: action, method, schema, fields。
    """
    spec = json.loads(SPEC.read_text())
    schemas = spec["components"]["schemas"]
    operations = spec["paths"]["/api/v1/platform/open-models/{code}" + action]
    assert set(operations) == {method}
    spec_op = operations[method]
    assert set(spec_op["responses"]) == {"200", "422"}
    envelope_name = spec_op["responses"]["200"]["content"]["application/json"][
        "schema"
    ]["$ref"].rsplit("/", 1)[-1]
    wrapper = schemas[envelope_name]["properties"]
    assert set(wrapper) == {"code", "message", "data", "trace_id", "details"}
    assert {"$ref": f"#/components/schemas/{schema}"} in wrapper["data"][
        "anyOf"
    ]
    assert set(schemas[schema]["properties"]) == fields
    if method == "post":
        request = spec_op["requestBody"]["content"]["application/json"][
            "schema"
        ]["$ref"].rsplit("/", 1)[-1]
        assert schemas[request]["required"] == ["rows"]
        assert schemas[request]["additionalProperties"] is False
        assert schemas[request]["properties"]["rows"]["type"] == "array"


def test_numeric_and_missing_predictions_retain_batch_order() -> None:
    """验证批量预测输出保留数值、空值与原始顺序。"""
    result = OpenModelPredictOut(
        model=OpenModelInfoOut(code="existing", version=1),
        predictions=[7.5, None, 0],
    )
    assert result.model_dump(mode="json") == {
        "model": {"code": "existing", "version": 1},
        "predictions": [7.5, None, 0],
        "warnings": [],
    }


def test_public_error_payload_keeps_field_details() -> None:
    """验证公开错误载荷保留字段级校验明细。"""
    common = {
        "code": 41423,
        "data": None,
        "message": "输入无效",
        "trace_id": "",
    }
    assert error_payload(code=41423, message="输入无效") == common
    item = FieldError(field="rows.0.temp", code="invalid", message="需要数值")
    assert error_payload(code=41423, message="输入无效", details=(item,)) == {
        **common,
        "details": [
            {"field": "rows.0.temp", "code": "invalid", "message": "需要数值"}
        ],
    }


def test_legacy_graph_can_pass_between_patch_transfer_and_run_snapshot() -> (
    None
):
    """验证旧格式工作流图可无损往返更新、导入导出与快照校验。"""
    old = linear_graph().model_dump(mode="json")
    assert set(old) == {"format_version", "nodes", "edges"}
    patch = PipelineUpdateIn.model_validate({"graph": old})
    assert patch.expected_graph_revision is None
    assert patch.graph is not None
    assert patch.graph.model_dump(mode="json") == old
    transfer = document(patch.graph)
    round_trip = PipelineTransferDocument.model_validate_json(
        transfer.model_dump_json()
    )
    assert round_trip.pipeline.graph.model_dump(mode="json") == old
    assert PipelineGraph.model_validate(old).model_dump() == old


def test_catalog_negotiation_never_changes_template_parameters() -> None:
    """验证画布协议版本协商不影响算子基础输出字段。"""
    spec = registry.get("ledger_source").spec().model_dump()
    legacy = OperatorOut.model_validate(spec)
    catalog = CanvasOperatorOut.model_validate(spec)
    for version in (None, "1.1"):
        with canvas_format(version):
            assert "observation_kinds" not in legacy.model_dump()
            assert ("observation_kinds" in catalog.model_dump()) == bool(
                version
            )


def test_transfer_warns_about_unnamed_time_series_shape() -> None:
    """验证导出导入检查对未声明的时序观察列发出告警。"""
    graph = linear_graph()
    graph.node_by_id()["s"].config["columns"] = []
    stamped = PipelineGraph.model_validate(
        {
            **graph.model_dump(),
            "format_version": "1.1",
            "observations": [
                {
                    "id": "plot",
                    "kind": "time_series",
                    "source_node": "s",
                    "source_port": "frame",
                    "columns": ["temp"],
                }
            ],
        }
    )
    result = inspect_document(document(stamped))
    assert result.can_import
    assert any(
        i.node_id == "plot" and i.level == "warning" and "temp" in i.message
        for i in result.issues
    )


def test_replayed_receipt_regains_hash_without_changing_old_client_wire() -> (
    None
):
    """验证新协议可从旧版缓存响应补齐版本摘要与计算键。"""
    graph = linear_graph()
    record = PipelineOut(
        id=uuid.uuid4(),
        code="existing",
        name="已存工作流",
        description=None,
        folder_id=None,
        node_count=len(graph.nodes),
        source_table_codes=[],
        created_by_name=None,
        created_at=datetime.now(UTC),
        updated_at=datetime.now(UTC),
        graph=graph,
    )
    with canvas_format(None):
        cached = canvas_ok(record).model_dump(mode="json")["data"]
        assert "graph_revision" not in cached
    with canvas_format("1.1"):
        replay = canvas_ok(PipelineOut.model_validate(cached)).data
        assert replay is not None
        assert replay.graph_revision == revision_of(
            graph.model_dump(mode="json")
        )
        assert replay.computation_key == draft_computation_key(graph)
