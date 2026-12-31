"""定义算子单步执行任务的数据契约与执行入口。"""

from dataclasses import dataclass, field
from typing import Any

from platform_server.apps.modeling.operators import (
    Frame,
    ReportBlock,
    registry,
)
from platform_server.apps.modeling.services.artifact_store import (
    SealedArtifact,
    load,
    seal,
)
from platform_server.apps.modeling.services.preview import (
    PreparedPreview,
    prepare_preview,
    summarize,
)


@dataclass(frozen=True)
class NodePayload:
    """描述单次算子执行所需的全部输入数据与运行配置。"""

    operator: str
    config: dict[str, Any]
    inputs: dict[str, Any]
    tz_offset_minutes: int
    split_plan: dict[str, Any] | None
    model_artifact: SealedArtifact | None = None
    #: 复用已拟合参数，空字典表示已完成拟合
    fitted: dict[str, Any] | None = None
    business_timezone: str | None = None


@dataclass(frozen=True)
class NodeResult:
    """描述单次算子执行返回的输出、拟合参数与摘要结果。"""

    #: 按输出端口建键的结果数据
    outputs: dict[str, Any]
    #: 算子拟合得到的可复用参数
    fitted: dict[str, Any] | None = None
    #: 逐端口输入输出列与轻量元信息
    io: dict[str, Any] = field(default_factory=dict[str, Any])
    #: 序列化封存后的模型产物
    artifact: SealedArtifact | None = None
    #: 结果报告块集合
    report: tuple[ReportBlock, ...] = ()
    #: 按输出端口建键的结果摘要
    previews: dict[str, PreparedPreview] = field(
        default_factory=dict[str, PreparedPreview]
    )


def run_node_payload(payload: NodePayload) -> NodeResult:
    """执行单个算子并返回输出、拟合参数、产物与摘要。Args: payload。"""
    operator, _ = registry.build(payload.operator, payload.config)
    operator.bind_runtime(
        tz_offset_minutes=payload.tz_offset_minutes,
        split_plan=payload.split_plan,
        business_timezone=payload.business_timezone,
    )
    if payload.model_artifact is not None:
        sealed = payload.model_artifact
        operator.attach_estimator(
            load(
                sealed.payload,
                digest=sealed.digest,
                format_version=sealed.format_version,
                runtime=sealed.runtime,
            )
        )
    if payload.fitted is not None:
        operator.load_fitted(payload.fitted)
    outputs = operator.run(payload.inputs)
    estimator = operator.trained_estimator()
    return NodeResult(
        outputs=outputs,
        fitted=operator.dump_fitted(),
        artifact=None if estimator is None else seal(estimator),
        io={
            "inputs": _keys_by_port(payload.inputs),
            "outputs": _keys_by_port(outputs),
            "output_meta": _meta_by_port(outputs),
        },
        report=operator.report(),
        previews={
            port: prepare_preview(summarize(value))
            for port, value in outputs.items()
        },
    )


def _keys_by_port(values: dict[str, Any]) -> dict[str, list[str]]:
    """提取帧类型端口的列名与顺序。Args: values。"""
    return {
        port: list(value.keys)
        for port, value in values.items()
        if isinstance(value, Frame)
    }


def _meta_by_port(values: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """提取帧类型端口的轻量列元信息与起始时刻。Args: values。"""
    meta: dict[str, dict[str, Any]] = {}
    for port, value in values.items():
        if not isinstance(value, Frame):
            continue
        entry: dict[str, Any] = {
            "columns": [
                {
                    "key": col.key,
                    "dtype": col.dtype,
                    "name": col.name,
                    "unit": col.unit,
                }
                for col in value.columns
            ]
        }
        if value.index:
            entry["first_index"] = value.index[0]
        if value.provenance.since is not None:
            entry["since"] = value.provenance.since.isoformat()
        meta[port] = entry
    return meta
