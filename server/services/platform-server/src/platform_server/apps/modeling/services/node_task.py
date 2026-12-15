"""子进程侧入口：跑一个算子实例，并把发布件要用的三样东西一起交回来。

⚠ 必须是**模块级纯函数**：pickle 只认模块级名字，闭包与实例方法交不进进程池。
⚠ 子进程是全新解释器，先 import 一次算子包触发注册，再按 code 取类
（docs/MODELING_DESIGN.md D17b）。
⚠ 拟合参数与逐步列集**必须在这里回传**：算子实例用完即弃，它学到的东西不跟着
输出走，留在子进程里就再也拿不回来了（docs/MODELING_PLATFORM_DESIGN.md D1）。
"""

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
    """交给子进程的一整包。全是纯数据，跨进程可 pickle。"""

    operator: str
    config: dict[str, Any]
    inputs: dict[str, Any]
    tz_offset_minutes: int
    split_plan: dict[str, Any] | None
    model_artifact: SealedArtifact | None = None
    #: 测试分支由训练节点回灌的参数。空字典仍代表已拟合。
    fitted: dict[str, Any] | None = None
    business_timezone: str | None = None


@dataclass(frozen=True)
class NodeResult:
    """一个算子跑完交回来的全部东西。全是纯数据，跨进程可 pickle。"""

    #: 按输出端口建键的负载
    outputs: dict[str, Any]
    #: 这一步学到的参数，按列 key 建键；不带拟合的算子是 `None`
    fitted: dict[str, Any] | None = None
    #: 逐端口输入输出列与轻量元信息（inputs / outputs / output_meta）
    io: dict[str, Any] = field(default_factory=dict[str, Any])
    #: 走二进制通道的算子交出来的封存件；纯 JSON 那些是 `None`。
    #: ⚠ **在子进程里就封好**：估计器对象跨不回来（它自己就是要序列化的
    #: 那个东西），而封存件是纯字节，跨得回来
    artifact: SealedArtifact | None = None
    #: 结果面上要讲的块。⚠ 与拟合参数同理：算子实例用完即弃，讲解不跟着输出走，
    #: 留在子进程里就再也拿不回来了（docs/MODELING_RESULT_VIEW_DESIGN.md §4.4）
    report: tuple[ReportBlock, ...] = ()
    #: 按端口建键、已压进单份字节上限的结果摘要。
    previews: dict[str, PreparedPreview] = field(
        default_factory=dict[str, PreparedPreview]
    )


def run_node_payload(payload: NodePayload) -> NodeResult:
    """在子进程里跑一个算子并回它的输出、拟合参数与逐端口列集。

    ⚠ 回传的必须是纯数据：帧是 dict / list，模型端口装的是可服务表示而不是
    估计器对象——估计器在子进程里用完即弃。
    Args: payload。
    """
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
    """端口上装的是帧时，记下它的列 key 与顺序；不是帧的端口不记。

    Args: values。
    """
    return {
        port: list(value.keys)
        for port, value in values.items()
        if isinstance(value, Frame)
    }


def _meta_by_port(values: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """记录帧端口的轻量列元信息与首个时刻，不计入摘要字节预算。

    Args: values。
    """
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
