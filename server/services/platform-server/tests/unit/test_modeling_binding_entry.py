"""验证模型绑定入口契约解析与公式形参生成规则。

参见 docs/MODELING_PLATFORM_DESIGN.md D4 / D5 / D18。
"""

from typing import Any

from platform_server.apps.modeling.services.formula_registration import (
    expression_of,
    param_names_of,
)
from platform_server.apps.modeling.services.model_schema import entry_keys_of

TEMPERATURE = "温度"  # 温度列名
LOAD = "负荷"  # 负荷列名
DERIVED = "ts_hour"  # 派生特征列名


class FakeVersion:
    """模拟发布态模型版本对象的测试替身。"""

    def __init__(
        self, signature: dict[str, Any], feature_keys: list[str]
    ) -> None:
        """初始化模拟模型版本属性。Args: signature, feature_keys。"""
        self.signature_json = signature
        self.feature_keys = feature_keys
        self.name = "能耗模型"
        self.version = 3


def _signature(*columns: tuple[str, str]) -> dict[str, Any]:
    """构造仅包含入口列的模型签名。Args: columns（键名与显示名元组）。"""
    return {"inputs": [{"key": key, "label": label} for key, label in columns]}


def test_the_entry_contract_wins_over_the_feature_list() -> None:
    """验证存在签名时入口列优先采用签名定义。"""
    version = _signature((TEMPERATURE, "环境温度"), (LOAD, "瞬时负荷"))
    assert entry_keys_of(version, [TEMPERATURE, LOAD, DERIVED]) == [
        TEMPERATURE,
        LOAD,
    ]


def test_an_old_version_falls_back_to_its_feature_list() -> None:
    """验证签名为空时回退至特征列列表。"""
    assert entry_keys_of({}, [TEMPERATURE, LOAD]) == [TEMPERATURE, LOAD]


def test_param_names_prefer_the_display_name() -> None:
    """验证形参名优先采用列显示名。"""
    version = FakeVersion(
        _signature((TEMPERATURE, "环境温度"), (LOAD, "瞬时负荷")),
        [TEMPERATURE, LOAD, DERIVED],
    )
    assert param_names_of(version) == [
        "环境温度",
        "瞬时负荷",
    ]


def test_an_illegal_display_name_falls_back_to_the_key() -> None:
    """验证显示名含非法字符时回退至列键名。"""
    version = FakeVersion(
        _signature((TEMPERATURE, "环境 温度(℃)"), (LOAD, "瞬时负荷")),
        [TEMPERATURE, LOAD],
    )
    assert param_names_of(version) == [
        TEMPERATURE,
        "瞬时负荷",
    ]


def test_duplicated_display_names_fall_back_to_keys() -> None:
    """验证显示名重复时全部回退至列键名。"""
    version = FakeVersion(
        _signature((TEMPERATURE, "读数"), (LOAD, "读数")),
        [TEMPERATURE, LOAD],
    )
    assert param_names_of(version) == [
        TEMPERATURE,
        LOAD,
    ]


def test_the_expression_quotes_the_code() -> None:
    """验证生成的公式表达式为模型编码添加单引号。"""
    assert expression_of("一键能耗", ["环境温度", "瞬时负荷"]) == (
        "PREDICT('一键能耗', {环境温度}, {瞬时负荷})"
    )


def test_the_param_order_follows_the_entry_order() -> None:
    """验证形参顺序严格遵循入口契约定义顺序。"""
    version = FakeVersion(
        _signature((LOAD, "瞬时负荷"), (TEMPERATURE, "环境温度")),
        [TEMPERATURE, LOAD],
    )
    assert param_names_of(version) == [
        "瞬时负荷",
        "环境温度",
    ]
