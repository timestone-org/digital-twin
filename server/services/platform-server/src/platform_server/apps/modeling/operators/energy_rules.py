"""能源规则算子及可发布的结构化核算入口；口径见 platform ADR-0004。"""

import math
from collections import Counter
from collections.abc import Iterator
from typing import Any

from pydantic import ValidationError

from platform_server.apps.modeling.operators.base import (
    CONTRACT_FRAME,
    CONTRACT_MODEL,
    ColumnsByPort,
    OperatorBase,
    OperatorConfig,
    OperatorError,
    PortSpec,
)
from platform_server.apps.modeling.operators.energy_rule_calculation import (
    evaluate_energy_rule,
)
from platform_server.apps.modeling.operators.energy_rule_config import (
    TASK_RULES,
    EnergyRulesConfig,
    required_columns,
)
from platform_server.apps.modeling.operators.energy_rule_details import (
    detail_columns,
    detail_row,
)
from platform_server.apps.modeling.operators.frame import (
    CellValue,
    Frame,
    FrameColumn,
    frame_input,
)
from platform_server.apps.modeling.operators.payloads import ModelPayload
from platform_server.apps.modeling.operators.registry import register_operator
from platform_server.apps.modeling.operators.reporting import (
    BlockAt,
    ReportBlock,
    RowCounts,
    Scale,
    breakdown_block,
    rows_block,
)

SUMMARY_KEY = "rule_value"  # 计算摘要主数值列名
MAX_RULE_REPORT_SAMPLES = 3  # 报告保留的样例结果数


@register_operator
class EnergyRules(OperatorBase):
    """无拟合、无目标列的能源确定性规则模型。"""

    config: OperatorConfig

    CODE = "energy_rules"  # 算子唯一编码
    MODEL_TASK = TASK_RULES  # 模型任务类型标识
    NAME = "能源业务规则"  # 算子显示名称
    # 算子功能描述
    DESCRIPTION = "按明确阈值、计量分类与流向拓扑计算，并返回可核对的业务明细"
    CATEGORY = "model"  # 算子所属分类
    ICON = "activity"  # 算子图标标识
    CONFIG_MODEL = EnergyRulesConfig  # 算子配置模型
    INPUTS = (  # 输入端口定义
        PortSpec(name="frame", contract=CONTRACT_FRAME, label="业务观测"),
    )
    OUTPUTS = (  # 输出端口定义
        PortSpec(name="model", contract=CONTRACT_MODEL, label="规则模型"),
        PortSpec(name="scored", contract=CONTRACT_FRAME, label="计算摘要"),
        PortSpec(name="details", contract=CONTRACT_FRAME, label="核算明细"),
    )
    SERVING_CHANNEL = "json"  # 在线服务通道标识

    def __init__(self, config: OperatorConfig) -> None:
        """初始化能源规则算子。Args: config。"""
        super().__init__(config)
        self._results: list[dict[str, object]] | None = None
        self._summary_values: list[float] = []
        self._status_counts: Counter[str] = Counter()
        self._row_count = 0

    @property
    def rule_config(self) -> EnergyRulesConfig:
        """返回校验后的能源规则配置。"""
        if not isinstance(self.config, EnergyRulesConfig):
            raise OperatorError("能源规则拿到了不匹配的配置")
        return self.config

    def input_columns(self) -> tuple[str, ...]:
        """返回当前规则所需的输入列名。"""
        return required_columns(self.rule_config)

    @classmethod
    def describe_columns(
        cls, config: OperatorConfig, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        """计算摘要只包含主数值；Args: config, inputs。"""
        del inputs
        if not isinstance(config, EnergyRulesConfig):
            raise OperatorError("能源规则拿到了不匹配的配置")
        return {
            "scored": (SUMMARY_KEY,),
            "details": tuple(
                column.key for column in detail_columns(config.kind)
            ),
        }

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """固化规则配置并核算输入观测；Args: inputs。"""
        frame = frame_input(inputs, "frame")
        if not frame.rows:
            raise OperatorError("能源规则至少需要一条完整观测")
        self._results = []
        self._summary_values = []
        self._status_counts = Counter()
        self._row_count = frame.row_count
        values: list[float] = []
        columns = detail_columns(self.rule_config.kind)
        details: list[tuple[CellValue, ...]] = []
        for row in self._input_rows(frame):
            result = evaluate_energy_rule(self.rule_config, row)
            summary_value = self._summary(result)
            values.append(summary_value)
            details.append(detail_row(result, columns))
            status = _status_label(result)
            if status is not None:
                self._status_counts[status] += 1
            if len(self._results) < MAX_RULE_REPORT_SAMPLES:
                self._results.append(result)
        self._summary_values = values
        return {
            "model": ModelPayload(
                algo=self.CODE,
                task=TASK_RULES,
                feature_keys=self.input_columns(),
                target_key=None,
                hyper_params=self.rule_config.model_dump(mode="json"),
                fitted=self.dump_fitted(),
                serving_channel=self.SERVING_CHANNEL,
            ),
            "scored": Frame(
                columns=(
                    FrameColumn(
                        key=SUMMARY_KEY, name="规则计算主数值", dtype="number"
                    ),
                ),
                rows=tuple((value,) for value in values),
                index=frame.index,
                provenance=frame.provenance,
            ),
            "details": Frame(
                columns=columns,
                rows=tuple(details),
                index=frame.index,
                provenance=frame.provenance,
            ),
        }

    def calculate_rows(self, frame: Frame) -> list[dict[str, object]]:
        """线上线下共用的结构化规则计算；Args: frame。"""
        return [
            evaluate_energy_rule(self.rule_config, values)
            for values in self._input_rows(frame)
        ]

    def _input_rows(self, frame: Frame) -> Iterator[dict[str, object]]:
        """逐行校验输入形状；Args: frame。"""
        missing = set(self.input_columns()) - set(frame.keys)
        if missing:
            raise OperatorError(f"规则缺少业务列：{'、'.join(sorted(missing))}")
        if len(frame.keys) != len(set(frame.keys)):
            raise OperatorError("规则输入不能包含重复列")
        for row in frame.rows:
            if len(row) != len(frame.keys):
                raise OperatorError("规则输入的列数与观测值数量不一致")
            values: dict[str, object] = dict(zip(frame.keys, row, strict=True))
            yield values

    def predict_rows(self, frame: Frame) -> list[float]:
        """主数值仅用于摘要与发布校验；Args: frame。"""
        return [self._summary(result) for result in self.calculate_rows(frame)]

    @staticmethod
    def _summary(result: dict[str, object]) -> float:
        """提取规则结果中的主数值摘要。Args: result。"""
        value = result.get("summary_value")
        if not isinstance(value, (int, float)) or isinstance(value, bool):
            raise OperatorError("规则没有生成有效的计算摘要")
        return float(value)

    def dump_fitted(self) -> dict[str, Any]:
        """导出固化的规则配置参数。"""
        return {"config": self.rule_config.model_dump(mode="json")}

    def load_fitted(self, params: dict[str, Any]) -> None:
        """加载冻结的规则配置；Args: params。"""
        self.validate_fitted(params)
        self.config = EnergyRulesConfig.model_validate(params["config"])

    @classmethod
    def validate_fitted(cls, params: dict[str, Any]) -> None:
        """规则参数必须完整且可校验；Args: params。"""
        raw = params.get("config")
        if not isinstance(raw, dict):
            raise OperatorError("规则模型缺少有效参数")
        try:
            EnergyRulesConfig.model_validate(raw)
        except ValidationError as error:
            raise OperatorError("规则模型参数不合法") from error

    def report(self) -> tuple[ReportBlock, ...]:
        """返回整批规则核算的报告块。"""
        if self._results is None or not self._summary_values:
            return ()
        total = len(self._summary_values)
        mean_value = math.fsum(self._summary_values) / total
        stats = breakdown_block(
            BlockAt(zone="stats", title="整批规则主数值统计"),
            Scale(label="全部观测行的主数值汇总"),
            [
                {"key": "rows", "name": "核算行数", "value": total},
                {"key": "mean", "name": "均值", "value": mean_value},
                {
                    "key": "min",
                    "name": "最小值",
                    "value": min(self._summary_values),
                },
                {
                    "key": "max",
                    "name": "最大值",
                    "value": max(self._summary_values),
                },
            ],
        )
        chart = self._chart_block()
        return (
            rows_block(
                BlockAt(zone="step", title="按冻结业务规则逐行计算"),
                RowCounts(before=self._row_count, after=self._row_count),
            ),
            stats,
            chart,
        )

    def _chart_block(self) -> ReportBlock:
        """构建规则判定分布或样例摘要图表块。"""
        if self._status_counts:
            return breakdown_block(
                BlockAt(
                    zone="charts",
                    title="整批规则判定分布",
                    is_primary=True,
                ),
                Scale(label="全部观测行的规则判定计数", unit="行"),
                [
                    {"name": label, "value": count}
                    for label, count in self._status_counts.most_common()
                ],
            )
        return breakdown_block(
            BlockAt(
                zone="charts",
                title="计算摘要（前3条样例，完整明细见部署计算接口）",
                is_primary=True,
            ),
            Scale(label="规则主数值"),
            [
                {"name": f"观测{index + 1}", "value": self._summary(result)}
                for index, result in enumerate(self._results or [])
            ],
        )


def _status_label(result: dict[str, object]) -> str | None:
    """提取全批可聚合的判定状态名；Args: result。"""
    booleans = (
        ("is_compliant", "达标", "未达标"),
        ("is_abnormal", "供应异常", "供应正常"),
        ("is_fluctuating", "明显波动", "平稳"),
        ("is_balanced", "节点平衡", "节点不平衡"),
    )
    for key, yes, no in booleans:
        value = result.get(key)
        if isinstance(value, bool):
            return yes if value else no
    grade = result.get("grade")
    return grade if isinstance(grade, str) and grade else None


__all__ = [
    "TASK_RULES",
    "EnergyRules",
    "EnergyRulesConfig",
    "evaluate_energy_rule",
    "required_columns",
]
