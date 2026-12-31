"""验证数据台账路由在网关规则目录中的权限判定契约。"""

import pytest

from auth_server.apps.auth import catalog
from auth_server.apps.auth.services.matching import find_rule
from contract.rule_views import catalog_rule_views

PLATFORM_PREFIX = "/api/v1/platform"  # 平台接口前缀
SAMPLE_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6"  # 示例资源标识
TABLES = f"{PLATFORM_PREFIX}/dataset-tables"  # 台账集合路径
TABLE = f"{TABLES}/{SAMPLE_ID}"  # 单个台账路径
COLUMNS = f"{TABLE}/columns"  # 台账列集合路径

RECORDS = f"{TABLE}/records"  # 台账记录集合路径
RECORD = f"{RECORDS}/{SAMPLE_ID}"  # 单条记录路径

VIEW = frozenset({catalog.DATASET_VIEW})  # 台账查看权限集合
MANAGE = frozenset({catalog.DATASET_MANAGE})  # 台账管理权限集合
RECORD_WRITE = frozenset({catalog.DATASET_RECORD_WRITE})  # 记录写入权限集合
OVERRIDE = frozenset({catalog.DATASET_OVERRIDE})  # 人工修正权限集合
BACKFILL = frozenset({catalog.DATASET_BACKFILL})  # 回填重算权限集合
# 台账面全部权限码
DATASET_CODES = VIEW | MANAGE | RECORD_WRITE | OVERRIDE | BACKFILL

EXPECTED: tuple[tuple[str, str, frozenset[str]], ...] = (  # 端点期望权限映射
    (TABLES, "GET", VIEW),
    (TABLES, "POST", MANAGE),
    (TABLE, "GET", VIEW),
    (TABLE, "PATCH", MANAGE),
    (TABLE, "DELETE", MANAGE),
    (COLUMNS, "GET", VIEW),
    (COLUMNS, "POST", MANAGE),
    (f"{COLUMNS}:reorder", "POST", MANAGE),
    (f"{COLUMNS}/{SAMPLE_ID}", "PATCH", MANAGE),
    (f"{COLUMNS}/{SAMPLE_ID}", "DELETE", MANAGE),
    (f"{TABLE}/formula-functions", "GET", VIEW),
    (f"{TABLE}/formula:validate", "POST", MANAGE),
    (f"{TABLE}/formula:preview", "POST", MANAGE),
    (RECORDS, "GET", VIEW),
    (RECORDS, "POST", RECORD_WRITE),
    (RECORD, "PATCH", RECORD_WRITE),
    (RECORD, "DELETE", RECORD_WRITE),
    (f"{RECORD}/overrides", "PUT", OVERRIDE),
    (f"{RECORD}/overrides", "DELETE", OVERRIDE),
    (f"{TABLE}/overrides:clear", "POST", OVERRIDE),
    (f"{TABLE}/latest", "GET", VIEW),
    (f"{TABLES}:batch-latest", "POST", VIEW),
    (f"{TABLE}/series", "GET", VIEW),
    (f"{TABLE}:recompute", "POST", BACKFILL),
    (f"{TABLE}/backfill", "POST", BACKFILL),
    (f"{TABLE}/backfill", "GET", VIEW),
    (f"{TABLE}/backfill", "DELETE", BACKFILL),
)

DATASET_ROUTE_COUNT = 27  # 台账面端点总数


def test_the_documented_face_covers_every_dataset_route() -> None:
    """验证期望矩阵覆盖全部台账面端点。"""
    assert len(EXPECTED) == DATASET_ROUTE_COUNT


@pytest.mark.parametrize(("path", "method", "expected"), EXPECTED)
def test_each_endpoint_resolves_to_the_intended_codes(
    path: str, method: str, expected: frozenset[str]
) -> None:
    """验证每个台账面端点均匹配到期望的权限码。

    Args: path, method, expected。
    """
    rule = find_rule(catalog_rule_views(), path=path, method=method)
    assert rule is not None, f"{method} {path} 没有任何规则命中——闸 1 会拒绝"
    assert rule.permission_codes == expected


def test_no_dataset_route_falls_through_to_the_hvac_catch_all() -> None:
    """验证台账面端点不落入其他域兜底规则。"""
    for path, method, _ in EXPECTED:
        rule = find_rule(catalog_rule_views(), path=path, method=method)
        assert rule is not None
        assert rule.permission_codes <= DATASET_CODES


def test_the_formula_catalog_is_readable_with_the_view_code_alone() -> None:
    """验证公式函数目录仅需查看权限。"""
    rule = find_rule(
        catalog_rule_views(), path=f"{TABLE}/formula-functions", method="GET"
    )
    assert rule is not None
    assert rule.permission_codes == VIEW


def test_reordering_columns_is_not_satisfied_by_the_read_code() -> None:
    """验证列重排动作要求管理权限。"""
    rule = find_rule(
        catalog_rule_views(), path=f"{COLUMNS}:reorder", method="POST"
    )
    assert rule is not None
    assert rule.permission_codes == MANAGE


def test_a_viewer_can_read_but_cannot_change_the_table_definition() -> None:
    """验证只读角色仅拥有台账查看权限。"""
    viewer = frozenset(
        next(
            role for role in catalog.ROLES if role.name == catalog.ROLE_VIEWER
        ).codes
    )
    assert viewer >= VIEW
    assert viewer & (MANAGE | RECORD_WRITE | OVERRIDE | BACKFILL) == frozenset()


def test_reading_records_is_not_swallowed_by_the_record_write_fallback() -> (
    None
):
    """验证读取台账记录端点仅要求查看权限。"""
    rule = find_rule(catalog_rule_views(), path=RECORDS, method="GET")
    assert rule is not None
    assert rule.permission_codes == VIEW


def test_writing_an_override_is_not_satisfied_by_the_record_write_code() -> (
    None
):
    """验证人工修正端点要求独立的修正权限。"""
    for method in ("PUT", "DELETE"):
        rule = find_rule(
            catalog_rule_views(), path=f"{RECORD}/overrides", method=method
        )
        assert rule is not None, method
        assert rule.permission_codes == OVERRIDE


def test_recompute_is_not_satisfied_by_the_table_manage_code() -> None:
    """验证台账重算动作要求回填重算权限。"""
    rule = find_rule(
        catalog_rule_views(), path=f"{TABLE}:recompute", method="POST"
    )
    assert rule is not None
    assert rule.permission_codes == BACKFILL
