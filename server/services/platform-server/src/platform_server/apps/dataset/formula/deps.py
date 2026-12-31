"""提供公式依赖分析、环检测与整表计算计划编译能力。"""

from collections.abc import Mapping, Sequence
from dataclasses import InitVar, dataclass, field

from platform_server.apps.dataset.formula.errors import FormulaError
from platform_server.apps.dataset.formula.library import (
    EMPTY_LIBRARY,
    FormulaLibrary,
)
from platform_server.apps.dataset.formula.parser import parse_formula
from platform_server.apps.dataset.formula.refs import (
    ExternalRef,
    ParsedFormula,
    PrevRef,
    WholeRef,
    WindowRef,
)

_BUILT_BY_BUILD_PLAN = object()  # 计算计划内部构造令牌


@dataclass(frozen=True)
class ColumnFormula:
    """表示单列公式的编译输入。"""

    key: str
    name: str
    formula: str


@dataclass(frozen=True)
class ComputePlan:
    """表示整表公式编译生成的求值计划与失败信息。"""

    built_by: InitVar[object]
    # 可执行公式列的求值顺序
    order: list[str] = field(default_factory=list[str])
    # 按列键索引的已解析公式
    parsed: dict[str, ParsedFormula] = field(
        default_factory=dict[str, ParsedFormula]
    )
    # 按列键索引的编译失败原因
    failures: dict[str, str] = field(default_factory=dict[str, str])
    library: FormulaLibrary = EMPTY_LIBRARY

    def __post_init__(self, built_by: object) -> None:
        """校验计划必须由编译入口构造。Args: built_by。"""
        if built_by is not _BUILT_BY_BUILD_PLAN:
            raise TypeError("ComputePlan 只能由 build_plan 构造")

    @property
    def is_empty(self) -> bool:
        """判断计划是否既无待求值公式也无编译错误。"""
        return not self.order and not self.failures

    @property
    def prev_refs(self) -> set[PrevRef]:
        """返回计划中的全部跨行引用。"""
        return {ref for item in self.parsed.values() for ref in item.deps.prev}

    @property
    def window_refs(self) -> set[WindowRef]:
        """返回计划中的全部时间窗引用。"""
        return {
            ref for item in self.parsed.values() for ref in item.deps.window
        }

    @property
    def whole_refs(self) -> set[WholeRef]:
        """返回计划中的全部整列聚合引用。"""
        return {ref for item in self.parsed.values() for ref in item.deps.whole}

    @property
    def model_refs(self) -> set[str]:
        """返回计划引用的全部模型标识。"""
        return {
            ref.code for item in self.parsed.values() for ref in item.deps.model
        }

    @property
    def external_refs(self) -> set[ExternalRef]:
        """返回计划中的全部跨表直接引用。"""
        return {
            ref for item in self.parsed.values() for ref in item.deps.external
        }

    @property
    def needs_history(self) -> bool:
        """判断求值是否依赖当前行以外的历史或外部数据。"""
        return bool(
            self.prev_refs
            or self.window_refs
            or self.whole_refs
            or self.external_refs
        )

    @property
    def needs_whole(self) -> bool:
        """判断计划是否包含本表的整列聚合引用。"""
        return any(ref.table_code is None for ref in self.whole_refs)

    @property
    def external_table_codes(self) -> set[str]:
        """返回计划引用的全部外部台账编码。"""
        codes: set[str] = set()
        for item in self.parsed.values():
            codes |= item.deps.external_table_codes
        return codes


def build_plan(
    columns: Sequence[ColumnFormula],
    known_keys: set[str],
    *,
    known_tables: frozenset[str] = frozenset(),
    library: FormulaLibrary = EMPTY_LIBRARY,
) -> ComputePlan:
    """对整表公式执行解析、跨表校验与依赖排序。

    Args: columns, known_keys, known_tables, library。
    """
    parsed: dict[str, ParsedFormula] = {}
    failures: dict[str, str] = {}
    for column in columns:
        try:
            parsed[column.key] = _parse_column(
                column, known_keys, known_tables, library
            )
        except FormulaError as error:
            failures[column.key] = str(error)
    order = topo_order(_edges_of(parsed), set(parsed))
    return ComputePlan(
        _BUILT_BY_BUILD_PLAN,
        order=order,
        parsed=parsed,
        failures=failures,
        library=library,
    )


def topo_order(
    deps_by_key: Mapping[str, set[str]], all_keys: set[str]
) -> list[str]:
    """返回公式列的求值拓扑顺序，存在循环依赖时抛错。

    Args: deps_by_key, all_keys。
    """
    indegree = dict.fromkeys(all_keys, 0)
    dependents: dict[str, list[str]] = {key: [] for key in all_keys}
    for key in all_keys:
        for dep in deps_by_key.get(key, set()):
            if dep in all_keys:
                indegree[key] += 1
                dependents[dep].append(key)
    order = _drain(indegree, dependents)
    if len(order) != len(all_keys):
        cycle = _on_cycle(deps_by_key, all_keys - set(order))
        raise FormulaError(f"公式存在循环引用：{'、'.join(cycle)}")
    return order


def _on_cycle(
    deps_by_key: Mapping[str, set[str]], stuck: set[str]
) -> list[str]:
    """筛选出未排出节点中位于依赖环上的列。Args: deps_by_key, stuck。"""
    return sorted(
        key for key in stuck if key in _reachable(deps_by_key, key, stuck)
    )


def _reachable(
    deps_by_key: Mapping[str, set[str]], start: str, within: set[str]
) -> set[str]:
    """返回起点在限定集合内沿依赖可达的列。Args: deps_by_key, start, within。"""
    seen: set[str] = set()
    pending = [dep for dep in deps_by_key.get(start, set()) if dep in within]
    while pending:
        key = pending.pop()
        if key in seen:
            continue
        seen.add(key)
        pending.extend(
            dep for dep in deps_by_key.get(key, set()) if dep in within
        )
    return seen


def _drain(
    indegree: dict[str, int], dependents: Mapping[str, list[str]]
) -> list[str]:
    """按依赖顺序依次排出节点。Args: indegree, dependents。"""
    queue = sorted(key for key, degree in indegree.items() if degree == 0)
    order: list[str] = []
    while queue:
        key = queue.pop(0)
        order.append(key)
        for following in dependents[key]:
            indegree[following] -= 1
            if indegree[following] == 0:
                queue.append(following)
                queue.sort()
    return order


def _edges_of(parsed: Mapping[str, ParsedFormula]) -> dict[str, set[str]]:
    """构建用于拓扑排序的公式列依赖边映射。Args: parsed。"""
    return {
        key: set(item.deps.same_row)
        | {
            ref.key
            for ref in item.deps.window
            if ref.table_code is None and ref.key in parsed and ref.key != key
        }
        | {
            ref.key
            for ref in item.deps.whole
            if ref.table_code is None and ref.key in parsed
        }
        for key, item in parsed.items()
    }


def _parse_column(
    column: ColumnFormula,
    known_keys: set[str],
    known_tables: frozenset[str],
    library: FormulaLibrary,
) -> ParsedFormula:
    """解析单列公式并校验跨表引用。

    Args: column, known_keys, known_tables, library。
    """
    try:
        parsed = parse_formula(column.formula, known_keys, library=library)
        _require_known_tables(parsed.deps.external_table_codes, known_tables)
    except FormulaError as error:
        raise FormulaError(f"列「{column.name}」的公式有误：{error}") from error
    return parsed


def _require_known_tables(used: set[str], known_tables: frozenset[str]) -> None:
    """校验公式引用的台账编码是否全部存在。Args: used, known_tables。"""
    missing = sorted(used - known_tables)
    if missing:
        raise FormulaError(f"引用了不存在的台账：{'、'.join(missing)}")
