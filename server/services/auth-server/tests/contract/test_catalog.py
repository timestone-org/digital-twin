"""验证权限码目录、内置角色与路由规则的不变式契约。"""

from pydantic import ValidationError

from auth_server.apps.auth import catalog
from auth_server.apps.auth.models import PERMISSION_KINDS
from auth_server.apps.auth.schemas import RouteRuleCreateIn, RouteRuleUpdateIn
from auth_server.apps.auth.services.matching import decide, is_redundant
from contract.rule_views import catalog_rule_views

PUBLISHED_CODES = frozenset(  # 已发布的权限码集合
    {
        "user:view",
        "user:manage",
        "user:delete",
        "user:grant",
        "role:manage",
        "route_rule:view",
        "route_rule:manage",
        "ac:view",
        "ac:manage",
        "opcua:view",
        "opcua:operate",
        "opcua:manage",
        "dashboard:view",
        "dashboard:edit",
        "dashboard:manage",
        "collect:view",
        "collect:operate",
        "collect:manage",
        "assistant:use",
        "assistant:manage",
        "asset:view",
        "asset:manage",
        "effect_plugin:manage",
        "dataset:view",
        "dataset:manage",
        "dataset:record:write",
        "dataset:override",
        "dataset:backfill",
        "dataset:record:export",
        "formula:view",
        "formula:manage",
        "modeling:view",
        "modeling:manage",
        "modeling:run",
        "modeling:publish",
        "knowledge:use",
        "knowledge:write",
        "knowledge:manage",
        "llm:view",
        "llm:manage",
        "report:view",
        "report:manage",
        "report:render",
        "report:schedule",
        "hierarchy:view",
        "hierarchy:manage",
    }
)

PLATFORM_PREFIX = "/api/v1/platform"  # 平台接口前缀
SAMPLE_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6"  # 示例资源标识

# 大屏运行态依赖的读取端点
DASHBOARD_RUNTIME_READS: tuple[tuple[str, str], ...] = (
    (f"{PLATFORM_PREFIX}/dashboards/{SAMPLE_ID}", "GET"),
    (f"{PLATFORM_PREFIX}/point-histories", "GET"),
    (f"{PLATFORM_PREFIX}/point-histories:aggregate", "POST"),
    (f"{PLATFORM_PREFIX}/dataset-tables", "GET"),
    (f"{PLATFORM_PREFIX}/dataset-tables/{SAMPLE_ID}/series", "GET"),
)


def test_published_permission_codes_never_change() -> None:
    """验证目录权限码集合与已发布契约一致。"""
    assert catalog.ALL_CODES == PUBLISHED_CODES


def test_permission_codes_are_unique() -> None:
    """验证目录中的权限码无重复。"""
    codes = [item.code for item in catalog.PERMISSIONS]
    assert len(codes) == len(set(codes))


def test_every_permission_kind_is_one_of_the_four_tiers() -> None:
    """验证所有权限项类型均属于允许枚举。"""
    assert all(item.kind in PERMISSION_KINDS for item in catalog.PERMISSIONS)


def test_every_permission_carries_a_group_and_a_description() -> None:
    """验证所有权限项均配置完整分组与说明信息。"""
    blank = [
        item.code
        for item in catalog.PERMISSIONS
        if not (item.name and item.description)
        or not (item.group_code and item.group_label)
    ]
    assert blank == []


def test_each_group_code_carries_a_single_label() -> None:
    """验证同一分组标识对应唯一的显示标签。"""
    labels: dict[str, set[str]] = {}
    for item in catalog.PERMISSIONS:
        labels.setdefault(item.group_code, set()).add(item.group_label)
    assert {code for code, seen in labels.items() if len(seen) > 1} == set()


def test_sort_order_is_unique_within_each_group() -> None:
    """验证同一分组内权限项的排序值无冲突。"""
    seen: dict[str, list[int]] = {}
    for item in catalog.PERMISSIONS:
        seen.setdefault(item.group_code, []).append(item.sort_order)
    collisions = {
        code for code, orders in seen.items() if len(orders) != len(set(orders))
    }
    assert collisions == set()


def test_admin_role_is_derived_from_the_whole_catalog() -> None:
    """验证管理员内置角色包含全部权限码。"""
    admin = next(
        role for role in catalog.ROLES if role.name == catalog.ROLE_ADMIN
    )
    assert frozenset(admin.codes) == catalog.ALL_CODES


def test_viewer_role_is_derived_from_the_view_tier() -> None:
    """验证只读内置角色仅包含全部查看权限码。"""
    viewer = next(
        role for role in catalog.ROLES if role.name == catalog.ROLE_VIEWER
    )
    assert frozenset(viewer.codes) == frozenset(catalog.VIEW_CODES)


def test_the_viewer_role_reads_every_endpoint_a_bound_screen_needs() -> None:
    """验证只读角色可访问绑定大屏所需的全部读取端点。"""
    views = catalog_rule_views()
    held = frozenset(
        next(
            role for role in catalog.ROLES if role.name == catalog.ROLE_VIEWER
        ).codes
    )
    denied = [
        f"{method} {path}"
        for path, method in DASHBOARD_RUNTIME_READS
        if not decide(
            views, path=path, method=method, held_codes=held
        ).is_allowed
    ]
    assert denied == []


def test_role_manage_is_grouped_under_user_not_its_code_prefix() -> None:
    """验证角色管理权限归属用户分组。"""
    spec = next(
        item for item in catalog.PERMISSIONS if item.code == catalog.ROLE_MANAGE
    )
    assert spec.group_code == "user"


def test_every_route_rule_references_a_registered_code() -> None:
    """验证所有路由规则引用的权限码均已注册。"""
    unknown = {
        code
        for rule in catalog.ROUTE_RULES
        for code in rule.codes
        if code not in catalog.ALL_CODES
    }
    assert unknown == set()


def test_every_permission_code_is_consumed_by_a_route_rule() -> None:
    """验证每个注册权限码均至少被一条路由规则使用。"""
    consumed = {code for rule in catalog.ROUTE_RULES for code in rule.codes}
    assert catalog.ALL_CODES - consumed == set()


def test_route_rule_keys_are_unique() -> None:
    """验证路由规则的路径模式与 HTTP 方法组合唯一。"""
    keys = [
        (rule.path_pattern, rule.http_method) for rule in catalog.ROUTE_RULES
    ]
    assert len(keys) == len(set(keys))


def test_every_route_rule_passes_the_rule_input_schema() -> None:
    """验证内置路由规则均满足创建与更新入参校验。"""
    rejected: list[str] = []
    for rule in catalog.ROUTE_RULES:
        body = {
            "path_pattern": rule.path_pattern,
            "http_method": rule.http_method,
            "permission_codes": list(rule.codes),
            "match_mode": rule.match_mode,
            "priority": rule.priority,
            "description": rule.description or None,
        }
        for schema in (RouteRuleCreateIn, RouteRuleUpdateIn):
            try:
                schema.model_validate(body)
            except ValidationError as error:
                fields = sorted(
                    {str(item["loc"][0]) for item in error.errors()}
                )
                rejected.append(
                    f"{schema.__name__} {rule.http_method} "
                    f"{rule.path_pattern}: {fields}"
                )
    assert rejected == []


def test_no_route_rule_is_redundant() -> None:
    """验证内置路由规则目录中不存在冗余规则。"""
    views = catalog_rule_views()
    noise = [
        f"{view.http_method} {view.path_pattern}"
        for view in views
        if is_redundant(view, views)
    ]
    assert noise == []


def test_permission_groups_keep_catalog_order_and_sorting() -> None:
    """验证目录权限项保持约定分组顺序与组内排序。"""
    group_order: list[str] = []
    buckets: dict[str, list[int]] = {}
    for item in catalog.PERMISSIONS:
        if item.group_code not in buckets:
            buckets[item.group_code] = []
            group_order.append(item.group_code)
        buckets[item.group_code].append(item.sort_order)
    assert group_order == [
        "user",
        "system",
        "hvac",
        "opcua",
        "dashboard",
        "collect",
        "assistant",
        "asset",
        "dataset",
        "formula",
        "modeling",
        "knowledge",
        "llm",
        "report",
        "hierarchy",
    ]
    for orders in buckets.values():
        assert orders == sorted(orders)


def test_catalog_descriptions_are_plain_text_without_markdown_bold() -> None:
    """验证目录说明文案为纯文本且不含粗体标记。"""
    offenders = [
        *[
            f"permission:{item.code}"
            for item in catalog.PERMISSIONS
            if "**" in item.description
        ],
        *[
            f"role:{item.name}"
            for item in catalog.ROLES
            if "**" in item.description
        ],
        *[
            f"rule:{item.http_method} {item.path_pattern}"
            for item in catalog.ROUTE_RULES
            if "**" in item.description
        ],
    ]
    assert offenders == []
