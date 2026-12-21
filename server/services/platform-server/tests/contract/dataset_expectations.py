"""数据台账与公式库路由的预期权限码规则。"""

from platform_server.apps.dataset.catalog import (
    DATASET_BACKFILL,
    DATASET_MANAGE,
    DATASET_OVERRIDE,
    DATASET_RECORD_WRITE,
    DATASET_VIEW,
    FORMULA_MANAGE,
    FORMULA_VIEW,
)
from platform_server.settings import API_PREFIX

DATASET_PREFIXES = (f"{API_PREFIX}/dataset-tables",)  # 数据台账路由前缀集合
FORMULA_PREFIX = f"{API_PREFIX}/formulas"  # 公式库路由前缀
# 单表台账路由模板
DATASET_TABLE = f"{API_PREFIX}/dataset-tables/{{table_id}}"
DATASET_OVERRIDDEN = (  # 需人工修正权限的台账写路由
    (f"{DATASET_TABLE}/records/{{row_id}}/overrides", "PUT"),
    (f"{DATASET_TABLE}/records/{{row_id}}/overrides", "DELETE"),
    (f"{DATASET_TABLE}/overrides:clear", "POST"),
)
DATASET_BACKFILLED = (  # 需回填或重算权限的台账路由
    (f"{DATASET_TABLE}:recompute", "POST"),
    (f"{DATASET_TABLE}/backfill", "POST"),
    (f"{DATASET_TABLE}/backfill", "DELETE"),
)
DATASET_RECORD_READS = (  # 台账记录只读路由列表
    f"{DATASET_TABLE}/records",
    f"{DATASET_TABLE}/latest",
    f"{DATASET_TABLE}/series",
)
# 按查看权限放行的台账动作路由
DATASET_READ_ACTIONS = ((f"{API_PREFIX}/dataset-tables:batch-latest", "POST"),)


def dataset_expectation(path: str, method: str) -> frozenset[str] | None:
    """返回台账或公式库路由对应的预期权限码集合，非相关路由返回空。

    Args: path, method。
    """
    if path.startswith(FORMULA_PREFIX):
        return frozenset({FORMULA_VIEW if method == "GET" else FORMULA_MANAGE})
    if not any(path.startswith(prefix) for prefix in DATASET_PREFIXES):
        return None
    if (path, method) in DATASET_OVERRIDDEN:
        return frozenset({DATASET_OVERRIDE})
    if (path, method) in DATASET_BACKFILLED:
        return frozenset({DATASET_BACKFILL})
    if method == "GET" or (path, method) in DATASET_READ_ACTIONS:
        return frozenset({DATASET_VIEW})
    is_record = path.startswith(f"{DATASET_TABLE}/records")
    return frozenset({DATASET_RECORD_WRITE if is_record else DATASET_MANAGE})
