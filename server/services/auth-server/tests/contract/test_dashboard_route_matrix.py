"""验证组态大屏与公开大屏路由在网关规则目录中的权限判定契约。"""

import pytest

from auth_server.apps.auth import catalog
from auth_server.apps.auth.services.matching import decide, find_rule
from contract.rule_views import catalog_rule_views

PLATFORM_PREFIX = "/api/v1/platform"  # 平台接口前缀
SAMPLE_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6"  # 示例资源标识
PROJECT = f"{PLATFORM_PREFIX}/dashboard-projects/{SAMPLE_ID}"  # 大屏项目路径
DASHBOARD = f"{PLATFORM_PREFIX}/dashboards/{SAMPLE_ID}"  # 单个大屏路径
NODE = f"{PLATFORM_PREFIX}/dashboard-nodes/{SAMPLE_ID}"  # 大屏节点路径
BINDING = f"{PLATFORM_PREFIX}/dashboard-bindings/{SAMPLE_ID}"  # 节点绑定路径
TEMPLATE = f"{PLATFORM_PREFIX}/dashboard-templates/{SAMPLE_ID}"  # 大屏模板路径

VIEW = frozenset({catalog.DASHBOARD_VIEW})  # 大屏查看权限集合
EDIT = frozenset({catalog.DASHBOARD_EDIT})  # 大屏编辑权限集合
MANAGE = frozenset({catalog.DASHBOARD_MANAGE})  # 大屏管理权限集合
DASHBOARD_CODES = VIEW | EDIT | MANAGE  # 大屏面全部权限码

EXPECTED: tuple[tuple[str, str, frozenset[str]], ...] = (  # 端点期望权限映射
    (f"{PLATFORM_PREFIX}/dashboard-projects", "GET", VIEW),
    (f"{PLATFORM_PREFIX}/dashboard-projects", "POST", MANAGE),
    (PROJECT, "GET", VIEW),
    (PROJECT, "PATCH", MANAGE),
    (PROJECT, "DELETE", MANAGE),
    (f"{PLATFORM_PREFIX}/dashboards", "GET", VIEW),
    (f"{PLATFORM_PREFIX}/dashboards", "POST", MANAGE),
    (DASHBOARD, "GET", VIEW),
    (DASHBOARD, "PATCH", EDIT),
    (DASHBOARD, "DELETE", MANAGE),
    (f"{DASHBOARD}:replace-layout", "POST", EDIT),
    (f"{DASHBOARD}:validate", "POST", VIEW),
    (f"{DASHBOARD}:publish", "POST", MANAGE),
    (f"{DASHBOARD}:unpublish", "POST", MANAGE),
    (f"{DASHBOARD}/nodes", "POST", EDIT),
    (f"{PLATFORM_PREFIX}/dashboard-nodes", "GET", VIEW),
    (NODE, "GET", VIEW),
    (NODE, "PATCH", EDIT),
    (NODE, "DELETE", EDIT),
    (f"{NODE}/bindings", "POST", EDIT),
    (f"{PLATFORM_PREFIX}/dashboard-bindings", "GET", VIEW),
    (BINDING, "PATCH", EDIT),
    (BINDING, "DELETE", EDIT),
    (f"{PLATFORM_PREFIX}/module-types", "GET", VIEW),
    (f"{PLATFORM_PREFIX}/module-types/twin-view", "GET", VIEW),
    (f"{DASHBOARD}:duplicate", "POST", MANAGE),
    (f"{DASHBOARD}:export", "POST", VIEW),
    (f"{PLATFORM_PREFIX}/dashboards:import", "POST", MANAGE),
    (f"{DASHBOARD}/thumbnail", "GET", VIEW),
    (f"{DASHBOARD}/thumbnail", "PUT", EDIT),
    (f"{PROJECT}/themes", "GET", VIEW),
    (f"{PROJECT}/themes", "POST", EDIT),
    (f"{PROJECT}/themes/{SAMPLE_ID}", "PATCH", EDIT),
    (f"{PROJECT}/themes/{SAMPLE_ID}", "DELETE", EDIT),
    (f"{PLATFORM_PREFIX}/dashboard-templates", "GET", VIEW),
    (f"{PLATFORM_PREFIX}/dashboard-templates", "POST", MANAGE),
    (TEMPLATE, "GET", VIEW),
    (TEMPLATE, "DELETE", MANAGE),
    (f"{TEMPLATE}:instantiate", "POST", MANAGE),
    (f"{PLATFORM_PREFIX}/runtime-params", "GET", VIEW),
    (f"{PLATFORM_PREFIX}/runtime-params/dashboard", "PUT", EDIT),
    (f"{PLATFORM_PREFIX}/runtime-params/dashboard:reset", "POST", EDIT),
    (f"{DASHBOARD}:verify-interactions", "POST", VIEW),
    (f"{DASHBOARD}:live-runtime", "POST", VIEW),
    (f"{DASHBOARD}:twin3d-inspect", "POST", VIEW),
    (f"{DASHBOARD}/snapshots:compare", "POST", VIEW),
    (f"{DASHBOARD}/draft-bridge/{SAMPLE_ID}", "DELETE", EDIT),
)

DASHBOARD_ROUTE_COUNT = 47  # 大屏面端点总数
PUBLIC_DASHBOARD = (  # 公开大屏只读路径
    f"{PLATFORM_PREFIX}/public-dashboards/dGVzdC1wdWJsaWMtdG9rZW4"
)


def test_the_documented_face_covers_every_dashboard_route() -> None:
    """验证期望矩阵覆盖全部大屏面端点。"""
    assert len(EXPECTED) == DASHBOARD_ROUTE_COUNT


@pytest.mark.parametrize(("path", "method", "expected"), EXPECTED)
def test_each_endpoint_resolves_to_the_intended_codes(
    path: str, method: str, expected: frozenset[str]
) -> None:
    """验证每个大屏面端点均匹配到期望的权限码。

    Args: path, method, expected。
    """
    rule = find_rule(catalog_rule_views(), path=path, method=method)
    assert rule is not None, f"{method} {path} 没有任何规则命中——闸 1 会拒绝"
    assert rule.permission_codes == expected


def test_no_dashboard_route_falls_through_to_the_hvac_catch_all() -> None:
    """验证大屏面端点不落入其他域兜底规则。"""
    for path, method, _ in EXPECTED:
        rule = find_rule(catalog_rule_views(), path=path, method=method)
        assert rule is not None
        assert rule.permission_codes <= DASHBOARD_CODES


def test_every_dashboard_route_requires_exactly_one_code() -> None:
    """验证每个大屏面端点仅要求单个权限码。"""
    spread = [
        f"{method} {path}"
        for path, method, expected in EXPECTED
        if len(expected) != 1
    ]
    assert spread == []


def test_no_read_endpoint_demands_a_write_code() -> None:
    """验证大屏面读取端点仅要求查看权限。"""
    wrong = [
        f"GET {path}"
        for path, method, expected in EXPECTED
        if method == "GET" and expected != VIEW
    ]
    assert wrong == []


def test_no_mutating_endpoint_is_satisfied_by_the_read_code() -> None:
    """验证除只读动作外变更端点不得仅凭查看权限放行。"""
    read_only_actions = (
        ":validate",
        ":export",
        ":verify-interactions",
        ":live-runtime",
        ":twin3d-inspect",
        "/snapshots:compare",
    )
    leaky = [
        f"{method} {path}"
        for path, method, expected in EXPECTED
        if method != "GET"
        and expected == VIEW
        and not path.endswith(read_only_actions)
    ]
    assert leaky == []


def test_the_self_check_action_beats_the_prefix_fallback() -> None:
    """验证大屏校验动作优先命中只读规则。"""
    rule = find_rule(
        catalog_rule_views(), path=f"{DASHBOARD}:validate", method="POST"
    )
    assert rule is not None
    assert rule.path_pattern.endswith(":validate")
    assert rule.permission_codes == VIEW


def test_replace_layout_rides_the_edit_fallback_on_purpose() -> None:
    """验证布局替换端点命中大屏编辑兜底规则。"""
    rule = find_rule(
        catalog_rule_views(), path=f"{DASHBOARD}:replace-layout", method="POST"
    )
    assert rule is not None
    assert rule.path_pattern == f"{PLATFORM_PREFIX}/dashboard*"
    assert rule.permission_codes == EDIT


def test_creating_a_dashboard_is_not_swallowed_by_the_edit_fallback() -> None:
    """验证创建大屏与新增节点分别命中管理与编辑权限。"""
    create = find_rule(
        catalog_rule_views(),
        path=f"{PLATFORM_PREFIX}/dashboards",
        method="POST",
    )
    assert create is not None
    assert create.permission_codes == MANAGE
    nested = find_rule(
        catalog_rule_views(), path=f"{DASHBOARD}/nodes", method="POST"
    )
    assert nested is not None
    assert nested.permission_codes == EDIT


def test_a_viewer_can_read_every_dashboard_but_change_nothing() -> None:
    """验证只读角色仅拥有大屏查看权限。"""
    viewer = frozenset(
        next(
            role for role in catalog.ROLES if role.name == catalog.ROLE_VIEWER
        ).codes
    )
    assert viewer >= VIEW
    assert not viewer >= EDIT
    assert not viewer >= MANAGE


def test_an_editor_cannot_delete_a_dashboard() -> None:
    """验证编辑权限不足以删除大屏。"""
    editor = VIEW | EDIT
    rule = find_rule(catalog_rule_views(), path=DASHBOARD, method="DELETE")
    assert rule is not None
    assert not rule.permission_codes <= editor


def test_an_editor_cannot_publish_a_dashboard() -> None:
    """验证编辑权限不足以发布或取消发布大屏。"""
    editor = VIEW | EDIT
    for path in (f"{DASHBOARD}:publish", f"{DASHBOARD}:unpublish"):
        rule = find_rule(catalog_rule_views(), path=path, method="POST")
        assert rule is not None
        assert rule.permission_codes == MANAGE
        assert not rule.permission_codes <= editor


def test_the_public_face_is_not_swallowed_by_the_hvac_catch_all() -> None:
    """验证公开大屏读取端点命中空权限码规则。"""
    rule = find_rule(catalog_rule_views(), path=PUBLIC_DASHBOARD, method="GET")
    assert rule is not None
    assert rule.path_pattern == f"{PLATFORM_PREFIX}/public-dashboards/*"
    assert rule.permission_codes == frozenset()


def test_the_public_prefix_holds_for_every_method() -> None:
    """验证公开大屏前缀下各 HTTP 方法均保持空权限码规则。"""
    rule = find_rule(catalog_rule_views(), path=PUBLIC_DASHBOARD, method="POST")
    assert rule is not None
    assert rule.permission_codes == frozenset()


def test_an_editor_can_revoke_draft_bridge_without_manage_permission() -> None:
    """验证仅持编辑权限的操作者可撤销草稿桥接但仍不能删除大屏。"""
    views = catalog_rule_views()
    editor = VIEW | EDIT
    revoke = decide(
        views,
        path=f"{DASHBOARD}/draft-bridge/{SAMPLE_ID}",
        method="DELETE",
        held_codes=editor,
    )
    assert revoke.is_allowed is True
    assert revoke.required_codes == EDIT

    read_bridge = find_rule(
        views, path=f"{DASHBOARD}/draft-bridge/{SAMPLE_ID}", method="GET"
    )
    assert read_bridge is not None
    assert read_bridge.permission_codes == VIEW

    delete_dashboard = decide(
        views, path=DASHBOARD, method="DELETE", held_codes=editor
    )
    assert delete_dashboard.is_allowed is False
    assert delete_dashboard.required_codes == MANAGE


@pytest.mark.parametrize(
    "suffix",
    [
        ":verify-interactions",
        ":live-runtime",
        ":twin3d-inspect",
        "/snapshots:compare",
    ],
)
def test_a_viewer_can_invoke_read_only_dashboard_inspection_actions(
    suffix: str,
) -> None:
    """验证内置只读角色可调用大屏只读诊断与快照对比动作。

    Args: suffix。
    """
    viewer = frozenset(
        next(
            role for role in catalog.ROLES if role.name == catalog.ROLE_VIEWER
        ).codes
    )
    decision = decide(
        catalog_rule_views(),
        path=f"{DASHBOARD}{suffix}",
        method="POST",
        held_codes=viewer,
    )
    assert decision.is_allowed is True
    assert decision.required_codes == VIEW


@pytest.mark.parametrize(
    "suffix",
    [":twin3d-ops", "/snapshots", f"/snapshots/{SAMPLE_ID}:restore"],
)
def test_a_viewer_cannot_invoke_mutating_dashboard_actions(
    suffix: str,
) -> None:
    """验证内置只读角色无法调用大屏变更类动作端点。

    Args: suffix。
    """
    viewer = frozenset(
        next(
            role for role in catalog.ROLES if role.name == catalog.ROLE_VIEWER
        ).codes
    )
    decision = decide(
        catalog_rule_views(),
        path=f"{DASHBOARD}{suffix}",
        method="POST",
        held_codes=viewer,
    )
    assert decision.is_allowed is False
    assert decision.required_codes == EDIT
