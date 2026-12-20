"""验证算子目录注册、参数 schema 与推理边界契约。"""

import ast
import re
from pathlib import Path
from typing import Any, cast

import pytest

from platform_server.apps.dataset.protocols import (
    AGG_FUNCS as LEDGER_AGG_FUNCS,
)
from platform_server.apps.modeling.operators import (
    AGG_FUNCS,
    CATEGORIES,
    CONTRACT_MODEL,
    CONTRACTS,
    SERVING_CHANNELS,
    Frame,
    FrameColumn,
    OperatorBase,
    OperatorRegistryError,
    registry,
)
from platform_server.apps.modeling.operators.base import PREFETCHED_KEY
from platform_server.apps.modeling.operators.resample import (
    _FOLDERS as FOLDERS,
)

EXPECTED_CODES = (  # 已登记算子标识名单
    "anomaly_distance",
    "anomaly_model",
    "bdm_source",
    "binning",
    "cast_type",
    "clamp_prediction",
    "classification_metrics",
    "classification_model",
    "clip_outlier",
    "clustering_analysis",
    "column_math",
    "concat_rows",
    "correlation",
    "cross_validate",
    "cumulative_stats",
    "cyclic_time",
    "deduplicate",
    "describe_stats",
    "difference",
    "drop_missing",
    "energy_rules",
    "feature_importance",
    "fill_missing",
    "filter_rows",
    "group_aggregate",
    "hvac_compliance_zero",
    "hvac_shutdown_source",
    "hvac_startup_events",
    "hvac_startup_filter",
    "hvac_startup_source",
    "key_join",
    "lag_feature",
    "ledger_join",
    "ledger_source",
    "linear_regression",
    "logistic_regression",
    "numeric_transform",
    "one_hot",
    "pca",
    "rank_rows",
    "regression_metrics",
    "regression_model",
    "replace_prediction",
    "replace_values",
    "resample",
    "residual_analysis",
    "rolling_feature",
    "round_prediction",
    "sample_rows",
    "select_columns",
    "select_feature",
    "sort_rows",
    "split_dataset",
    "split_samples",
    "standardize",
    "text_transform",
    "time_feature",
    "time_shift",
    "tree_regressor",
)
# 禁止出现在算子码中的代码执行关键词
CODE_EXECUTION_WORDS = ("custom", "code", "script", "eval", "exec", "shell")
# 禁止出现在模块中的高风险调用或上传符号
FORBIDDEN_NAMES = ("eval(", "exec(", "importlib", "__import__", "UploadFile")
# 算子参数允许的基础字段类型
ALLOWED_CONFIG_TYPES = ("string", "integer", "number", "boolean", "array")
WIDGET_KEY = "x-dt-widget"  # 参数 schema 控件扩展键
COLUMN_WIDGET = "column"  # 列选择控件标记
TABLE_WIDGET = "table"  # 台账选择控件标记

MODELING_ROOT = (  # 建模模块源码根目录
    Path(__file__).resolve().parents[2]
    / "src"
    / "platform_server"
    / "apps"
    / "modeling"
)
ICON_REGISTRY = (  # 前端图标注册表路径
    Path(__file__).resolve().parents[5]
    / "web"
    / "packages"
    / "ui"
    / "src"
    / "components"
    / "DtIcon"
    / "registry.ts"
)
# 图标注册表条目名称匹配正则
ICON_NAME = re.compile(r"^  '?([a-z][a-z0-9-]*)'?:", re.MULTILINE)


def sources() -> list[Path]:
    """返回建模模块全部 Python 源码文件路径。"""
    return sorted(MODELING_ROOT.rglob("*.py"))


def test_the_registry_matches_the_written_roster() -> None:
    """验证注册表算子标识与约定名单一致。"""
    assert registry.codes() == EXPECTED_CODES


def test_a_duplicate_code_raises_instead_of_overwriting() -> None:
    """验证重复注册同名算子时抛出异常而非静默覆盖。"""

    class Clash(OperatorBase):
        """用于验证重名注册拒绝行为的占位算子。"""

        CODE = "standardize"
        NAME = "撞名"
        CATEGORY = "feature"

    with pytest.raises(OperatorRegistryError):
        registry.register(Clash)


def test_every_operator_exposes_its_ports() -> None:
    """验证每个算子声明有效且同侧唯一的输入输出端口。"""
    for spec in registry.specs():
        names = [port.name for port in (*spec.inputs, *spec.outputs)]
        assert names, spec.code
        for side in (spec.inputs, spec.outputs):
            side_names = [port.name for port in side]
            assert len(side_names) == len(set(side_names)), spec.code
        assert PREFETCHED_KEY not in names, spec.code


def test_every_port_declares_a_known_contract() -> None:
    """验证每个算子端口均声明已登记的契约类型。"""
    for spec in registry.specs():
        for port in (*spec.inputs, *spec.outputs):
            assert port.contract in CONTRACTS, spec.code


def test_every_operator_declares_a_known_category() -> None:
    """验证每个算子均归属已登记的分类。"""
    for spec in registry.specs():
        assert spec.category in CATEGORIES, spec.code


def test_all_five_categories_are_covered() -> None:
    """验证五类算子环节均至少登记一个算子。"""
    covered = {spec.category for spec in registry.specs()}
    assert covered == set(CATEGORIES)


def test_only_model_operators_declare_a_serving_channel() -> None:
    """验证仅产出模型的算子声明服务通道。"""
    for spec in registry.specs():
        produces = any(port.contract == "model@v1" for port in spec.outputs)
        if produces:
            assert spec.serving_channel in SERVING_CHANNELS, spec.code
        else:
            assert spec.serving_channel == "", spec.code


def test_every_operator_declares_the_columns_it_produces() -> None:
    """验证算子仅为其数据帧输出端口声明输出列。"""
    for code in EXPECTED_CODES:
        operator = registry.get(code)
        frame_ports = {
            port.name
            for port in operator.OUTPUTS
            if port.contract == "frame@v1"
        }
        declared = operator.describe_columns(
            _least_config(code),
            {port.name: ("甲", "乙") for port in operator.INPUTS},
        )
        assert set(declared) == frame_ports, code


def test_column_declarations_keep_their_order() -> None:
    """验证透传型算子保持输出列顺序不变。"""
    given = ("乙", "甲", "丙")
    for code in ("fill_missing", "standardize"):
        declared = registry.get(code).describe_columns(
            _least_config(code), {"frame": given}
        )
        assert declared["frame"] == given, code


def test_the_aggregation_roster_matches_the_ledger() -> None:
    """验证建模聚合函数集合与台账协议一致。"""
    assert AGG_FUNCS == LEDGER_AGG_FUNCS


def test_every_aggregation_has_a_way_to_fold() -> None:
    """验证每项聚合函数均存在对应的折算能力。"""
    assert set(AGG_FUNCS) - {"count"} == set(FOLDERS)


def test_every_operator_icon_is_registered_on_the_front_end() -> None:
    """验证每个算子的图标名均已在前端图标注册表中登记。"""
    registered = set(
        ICON_NAME.findall(ICON_REGISTRY.read_text(encoding="utf-8"))
    )
    assert registered, "图标注册表读出来是空的，路径大概挪了"
    for spec in registry.specs():
        assert (
            spec.icon in registered
        ), f"{spec.code} 的图标「{spec.icon}」没登记"


def test_config_schemas_only_use_closed_types() -> None:
    """验证算子参数 schema 仅使用允许的受限类型。"""
    for spec in registry.specs():
        for name, field in _properties(spec.config_schema).items():
            resolved = _resolved(spec.config_schema, field)
            if field.get(WIDGET_KEY) == "column-aggregations":
                assert _kind_of(resolved) == "object"
                values = _resolved(
                    spec.config_schema, resolved["additionalProperties"]
                )
                assert set(values["enum"]) == set(AGG_FUNCS)
                assert resolved["maxProperties"] == 256
                assert field["default"] == {}
                continue
            if field.get(WIDGET_KEY) == "energy-rules-json":
                assert spec.code == "energy_rules"
                assert name in {"fields", "parameters", "meters", "topology"}
                assert _kind_of(resolved) in {"object", "array"}
                continue
            assert (
                _kind_of(resolved) in ALLOWED_CONFIG_TYPES
            ), f"{spec.code}.{name}"


def test_enumerated_fields_are_declared_as_enums() -> None:
    """验证含枚举语义说明的字符串参数显式声明 enum。"""
    for spec in registry.specs():
        for name, field in _properties(spec.config_schema).items():
            described = str(field.get("description", ""))
            resolved = _resolved(spec.config_schema, field)
            if "=" not in described or _kind_of(resolved) != "string":
                continue
            assert "enum" in resolved, f"{spec.code}.{name}"


def test_every_enum_value_is_explained_in_its_description() -> None:
    """验证每个枚举取值都在参数描述中包含说明。"""
    for spec in registry.specs():
        for name, field in _properties(spec.config_schema).items():
            resolved = _resolved(spec.config_schema, field)
            explained = _explained(str(field.get("description", "")))
            for value in resolved.get("enum", []):
                assert value in explained, f"{spec.code}.{name}:{value}"


def test_column_references_are_either_one_column_or_a_list_of_them() -> None:
    """验证列引用参数仅允许单列字符串或列名数组。"""
    for spec in registry.specs():
        for name, field in _properties(spec.config_schema).items():
            if field.get(WIDGET_KEY) != COLUMN_WIDGET:
                continue
            kind = _kind_of(_resolved(spec.config_schema, field))
            assert kind in ("string", "array"), f"{spec.code}.{name}"
            if kind == "array":
                items = field.get("items", {})
                assert _kind_of(items) == "string", f"{spec.code}.{name}"


def test_a_required_table_reference_rejects_an_empty_code() -> None:
    """验证必填台账引用参数拒绝空字符串。"""
    for spec in registry.specs():
        for name, field in _properties(spec.config_schema).items():
            if field.get(WIDGET_KEY) != TABLE_WIDGET:
                continue
            if name not in spec.config_schema.get("required", []):
                continue
            assert field.get("minLength") == 1, f"{spec.code}.{name}"


def test_no_operator_code_smells_of_running_user_code() -> None:
    """验证算子标识不包含任意代码执行相关词汇。"""
    for code in registry.codes():
        assert not any(word in code for word in CODE_EXECUTION_WORDS), code


def test_the_module_has_no_code_execution_surface() -> None:
    """验证建模模块源码不含高风险动态执行或文件上传接口。"""
    offenders = [
        f"{path.name}:{name}"
        for path in sources()
        for name in FORBIDDEN_NAMES
        if name in path.read_text(encoding="utf-8")
    ]
    assert offenders == []


def test_fitted_params_are_keyed_by_column_key() -> None:
    """验证算子拟合参数统一以非数字列名键标识。"""
    frame = _tiny_frame()
    for code in ("fill_missing", "standardize"):
        operator, _ = registry.build(code, {})
        operator.bind_runtime(tz_offset_minutes=480, split_plan=None)
        operator.run({"frame": frame})
        for key in operator.dump_fitted() or {}:
            assert isinstance(key, str), code
            assert not key.isdigit(), code


def test_fitted_params_round_trip() -> None:
    """验证导出的拟合参数可通过自身校验器往返校验。"""
    frame = _tiny_frame()
    for code in ("fill_missing", "standardize"):
        operator, _ = registry.build(code, {})
        operator.bind_runtime(tz_offset_minutes=480, split_plan=None)
        operator.run({"frame": frame})
        dumped = operator.dump_fitted() or {}
        registry.get(code).validate_fitted(dumped)
        assert dumped, code


def test_no_lazy_imports_hide_a_cycle() -> None:
    """验证建模模块源码不包含函数内导入语句。"""
    offenders: list[str] = []
    for path in sources():
        tree = ast.parse(path.read_text(encoding="utf-8"))
        offenders += [
            f"{path.name}:{child.lineno}"
            for parent in ast.walk(tree)
            if isinstance(parent, (ast.FunctionDef, ast.AsyncFunctionDef))
            for child in ast.walk(parent)
            if isinstance(child, (ast.Import, ast.ImportFrom))
        ]
    assert offenders == []


def test_the_engine_never_keys_context_by_alias() -> None:
    """验证执行引擎不以节点别名作为上下文键。"""
    source = (MODELING_ROOT / "services" / "run_executor.py").read_text(
        encoding="utf-8"
    )
    assert not re.search(r"\[\s*[a-z_]*\.alias", source)


def _tiny_frame() -> Frame:
    """构造包含两列数值的最小测试数据帧。"""
    return Frame(
        columns=(
            FrameColumn(key="甲", name="甲", dtype="number"),
            FrameColumn(key="乙", name="乙", dtype="number"),
        ),
        rows=((1.0, 2.0), (3.0, 5.0), (None, 8.0)),
    )


def _explained(description: str) -> set[str]:
    """提取字段描述中带等号说明的枚举取值集合。Args: description。"""
    parts = re.split(r"[；;]", description)
    return {
        part.split("=", 1)[0].strip() for part in parts if part.find("=") > 0
    }


def _properties(schema: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """提取 schema 中的字段属性字典。Args: schema。"""
    raw = schema.get("properties", {})
    return raw if isinstance(raw, dict) else {}


def _resolved(schema: dict[str, Any], field: dict[str, Any]) -> dict[str, Any]:
    """展开字段中的本地引用定义。Args: schema, field。"""
    ref = field.get("$ref")
    if not isinstance(ref, str):
        return field
    defs = schema.get("$defs", {})
    name = ref.rsplit("/", 1)[-1]
    target = defs.get(name) if isinstance(defs, dict) else None
    return target if isinstance(target, dict) else field


def _kind_of(field: dict[str, Any]) -> str:
    """推断 schema 字段的主类型名称。Args: field。"""
    if "enum" in field:
        return "string"
    kind = field.get("type")
    if isinstance(kind, str):
        return kind
    for branch in field.get("anyOf", []):
        if isinstance(branch, dict) and branch.get("type") != "null":
            return str(branch.get("type", ""))
    return ""


def _least_config(code: str) -> Any:
    """构造满足指定算子必填项的最小合法配置。Args: code。"""
    least: dict[str, Any] = {
        "identifiers": ["甲"],
        "room_id": "00000000-0000-0000-0000-000000000001",
        "table_code": "t",
        "target_column": "甲",
        "column": "甲",
        "columns": ["甲"],
        "left_column": "甲",
        "left_key": "甲",
        "right_key": "甲",
    }
    schema: dict[str, Any] = registry.get(code).CONFIG_MODEL.model_json_schema()
    required = cast("list[str]", schema.get("required", []))
    return registry.get(code).CONFIG_MODEL.model_validate(
        {name: least[name] for name in required if name in least}
    )


def test_no_serving_step_may_change_the_row_count() -> None:
    """验证启用推理的算子均不改变输入行数。"""
    guilty = [
        code
        for code in registry.codes()
        if registry.get(code).ENABLED_IN_SERVING
        and registry.get(code).CHANGES_ROW_COUNT
    ]
    assert guilty == []


def test_only_the_model_step_declares_a_serving_channel() -> None:
    """验证仅产出模型的算子声明推理服务通道。"""
    wrong = [
        code
        for code in registry.codes()
        if registry.get(code).SERVING_CHANNEL
        and not any(
            port.contract == CONTRACT_MODEL
            for port in registry.get(code).OUTPUTS
        )
    ]
    assert wrong == []


TEMPLATE_SPEC = (  # 前端模板测试用例文件路径
    Path(__file__).resolve().parents[5]
    / "web/app/tests/pages/Modeling/scripts/templates.test.ts"
)
_KNOWN_BLOCK = re.compile(  # 前端算子名单提取正则
    r"const KNOWN_OPERATORS = new Set\(\[(?P<body>.*?)\]\)", re.DOTALL
)


def test_the_frontend_template_roster_only_names_real_operators() -> None:
    """验证前端模板算子名单中的标识均已在后端注册。"""
    found = _KNOWN_BLOCK.search(TEMPLATE_SPEC.read_text("utf-8"))
    assert found is not None, "前端那组模板用例里找不到算子名单"
    named = set(re.findall(r"'([a-z_]+)'", found.group("body")))
    assert named
    assert sorted(named - set(registry.codes())) == []
