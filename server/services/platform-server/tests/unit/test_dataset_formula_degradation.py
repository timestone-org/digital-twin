"""验证公式依赖解析、成环校验与渲染失败等异常路径的降级行为。

见 docs/DATASET_DESIGN.md §5.9、§7.13。
"""

from typing import Any

import pytest

from platform_server.apps.dataset.formula import ExternalKey, parse_formula
from platform_server.apps.dataset.models import DatasetColumn
from platform_server.apps.dataset.services import formula_service
from platform_server.apps.dataset.services.formula_cycles import (
    check_no_cycle,
)
from platform_server.apps.dataset.services.presenters import to_deps_out


def a_column(**values: Any) -> DatasetColumn:
    """构造未入库的台账列定义。

    Args: values。
    """
    return DatasetColumn(
        table_id=None,
        key=values.get("key", "甲"),
        name=values.get("key", "甲"),
        data_type="number",
        source=values.get("source", "formula"),
        agg="avg",
        order_index=0,
        is_required=False,
        formula=values.get("formula"),
        formula_deps=values.get("formula_deps"),
    )


def test_a_dependency_blob_that_will_not_read_becomes_no_blob() -> None:
    """验证无法读取的依赖数据序列化为空。"""
    assert to_deps_out({"same_row": "不是个列表"}) is None


@pytest.mark.parametrize("blob", [None, "字符串", 42, []])
def test_a_blob_that_is_not_an_object_becomes_no_blob(blob: Any) -> None:
    """验证非对象类型的依赖数据序列化为空。

    Args: blob。
    """
    assert to_deps_out(blob) is None


def test_a_well_formed_blob_reads_back() -> None:
    """验证合法依赖数据可正常序列化输出。"""
    parsed = parse_formula("{a} + PREV({b})")
    assert to_deps_out(parsed.deps.to_json()) is not None


@pytest.mark.parametrize(
    "blob",
    [
        {},
        {"same_row": "不是个列表"},
        {"window": "不是个列表"},
        {"window": ["不是个对象"]},
        {"same_row": [1, 2]},
    ],
)
def test_a_malformed_blob_contributes_no_edges_instead_of_crashing(
    blob: dict[str, Any],
) -> None:
    """验证畸形依赖数据在环检测中被安全忽略而不抛出异常。

    Args: blob。
    """
    columns = [a_column(key="甲", formula_deps=blob)]
    deps = parse_formula("1").deps
    assert check_no_cycle(columns, key="乙", deps=deps) is None


def test_a_column_that_is_not_a_formula_column_draws_no_edges() -> None:
    """验证非公式列不参与循环依赖边构建。"""
    columns = [a_column(key="甲", source="manual")]
    deps = parse_formula("{甲} + 1").deps
    assert check_no_cycle(columns, key="乙", deps=deps) is None


def test_a_renderer_failure_leaves_the_verdict_intact(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证公式渲染失败时安全降级为空结果。

    Args: monkeypatch。
    """

    def explode(*_args: object, **_kwargs: object) -> dict[str, Any]:
        """模拟渲染器递归溢出异常。

        Args: _args, _kwargs。
        """
        raise RecursionError

    monkeypatch.setattr(formula_service, "to_notation", explode)
    assert formula_service._render(parse_formula("{a} + 1"), []) == (
        None,
        None,
    )


@pytest.mark.parametrize(
    ("key", "expected"),
    [
        (("prev", "能耗", 1), "PREV({能耗})"),
        (("prev", "能耗", 3), "PREV({能耗}, 3)"),
        (("win", "SUM_OVER", "产量", "3mo"), "SUM_OVER({产量}, '3mo')"),
        (("all", "AVG_ALL", "能耗"), "AVG_ALL({能耗})"),
        (("ext", "src", "基准"), "{src.基准}"),
    ],
)
def test_a_prefetch_key_reads_back_as_something_the_user_could_have_typed(
    key: ExternalKey, expected: str
) -> None:
    """验证预取键可还原为对应的公式调用文本。

    Args: key, expected。
    """
    assert formula_service._describe(key) == expected


@pytest.mark.parametrize("source", ["{a} + {b}", "{a} + {b} + {c}", "{a} + 1"])
def test_a_pure_addition_is_recognised(source: str) -> None:
    """验证纯加法表达式可被正确识别。

    Args: source。
    """
    assert formula_service._is_pure_addition(parse_formula(source)) is True


@pytest.mark.parametrize(
    "source",
    [
        "{a} - {b}",
        "{a} * {b}",
        "{a} / {b}",
        "SUM({a}, {b})",
        "-{a} + {b}",
        "IF({a} > 0, {a}, {b})",
        "{a} + {b} if {c} else 0",
        "({a} > 0) and ({b} > 0)",
        "{a} > {b}",
    ],
)
def test_anything_but_a_pure_addition_gets_no_skip_missing_advice(
    source: str,
) -> None:
    """验证非纯加法表达式不会被识别为可忽略空值的加法。

    Args: source。
    """
    assert formula_service._is_pure_addition(parse_formula(source)) is False
