"""验证数据采集路由在网关规则目录中的权限判定契约。"""

import pytest

from auth_server.apps.auth import catalog
from auth_server.apps.auth.services.matching import find_rule
from contract.rule_views import catalog_rule_views

PLATFORM_PREFIX = "/api/v1/platform"  # 平台接口前缀
INTERNAL_PLAN = "/internal/v1/platform/collect-plan"  # 内部采集计划路径
SAMPLE_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6"  # 示例资源标识
SOURCE = f"{PLATFORM_PREFIX}/collect-sources/{SAMPLE_ID}"  # 采集源路径
POINT = f"{PLATFORM_PREFIX}/collect-points/{SAMPLE_ID}"  # 采集点位路径
HISTORIES = f"{PLATFORM_PREFIX}/point-histories"  # 点位历史集合路径

VIEW = frozenset({catalog.COLLECT_VIEW})  # 采集查看权限集合
OPERATE = frozenset({catalog.COLLECT_OPERATE})  # 采集操作权限集合
MANAGE = frozenset({catalog.COLLECT_MANAGE})  # 采集管理权限集合
COLLECT_CODES = VIEW | OPERATE | MANAGE  # 采集面全部权限码

EXPECTED: tuple[tuple[str, str, frozenset[str]], ...] = (  # 端点期望权限映射
    (f"{PLATFORM_PREFIX}/collect-sources", "GET", VIEW),
    (f"{PLATFORM_PREFIX}/collect-sources", "POST", MANAGE),
    (f"{PLATFORM_PREFIX}/collect-sources:discover-certificate", "POST", MANAGE),
    (
        f"{PLATFORM_PREFIX}/collect-sources:create-client-certificate",
        "POST",
        MANAGE,
    ),
    (
        f"{PLATFORM_PREFIX}/collect-sources:replace-client-certificate",
        "POST",
        MANAGE,
    ),
    (
        f"{PLATFORM_PREFIX}/collect-sources:read-client-certificate",
        "POST",
        MANAGE,
    ),
    (SOURCE, "GET", VIEW),
    (SOURCE, "PATCH", MANAGE),
    (SOURCE, "DELETE", MANAGE),
    (f"{SOURCE}:test", "POST", OPERATE),
    (f"{SOURCE}:browse", "POST", OPERATE),
    (f"{SOURCE}:browse-subtree", "POST", OPERATE),
    (f"{PLATFORM_PREFIX}/collect-points", "GET", VIEW),
    (f"{PLATFORM_PREFIX}/collect-points", "POST", MANAGE),
    (POINT, "PATCH", MANAGE),
    (POINT, "DELETE", MANAGE),
    (f"{POINT}:write", "POST", OPERATE),
    (HISTORIES, "GET", VIEW),
    (f"{HISTORIES}/latest", "GET", VIEW),
    (f"{HISTORIES}:aggregate", "POST", VIEW),
    (f"{PLATFORM_PREFIX}/collect-runtime-params", "GET", VIEW),
    (f"{PLATFORM_PREFIX}/collect-runtime-params/archive", "PUT", MANAGE),
    (
        f"{PLATFORM_PREFIX}/collect-runtime-params/archive:reset",
        "POST",
        MANAGE,
    ),
)

COLLECT_ROUTE_COUNT = 23  # 采集面端点总数
FIELD_ACTIONS = (  # 触发设备交互的操作端点
    (f"{SOURCE}:test", "POST"),
    (f"{SOURCE}:browse", "POST"),
    (f"{SOURCE}:browse-subtree", "POST"),
    (f"{POINT}:write", "POST"),
)


def test_the_documented_face_covers_every_collect_route() -> None:
    """验证期望矩阵覆盖全部采集面端点。"""
    assert len(EXPECTED) == COLLECT_ROUTE_COUNT


@pytest.mark.parametrize(("path", "method", "expected"), EXPECTED)
def test_each_endpoint_resolves_to_the_intended_codes(
    path: str, method: str, expected: frozenset[str]
) -> None:
    """验证每个采集面端点均匹配到期望的权限码。

    Args: path, method, expected。
    """
    rule = find_rule(catalog_rule_views(), path=path, method=method)
    assert rule is not None, f"{method} {path} 没有任何规则命中——闸 1 会拒绝"
    assert rule.permission_codes == expected


def test_no_collect_route_falls_through_to_the_hvac_catch_all() -> None:
    """验证采集面端点不落入其他域兜底规则。"""
    for path, method, _ in EXPECTED:
        rule = find_rule(catalog_rule_views(), path=path, method=method)
        assert rule is not None
        assert rule.permission_codes <= COLLECT_CODES


def test_every_collect_route_requires_exactly_one_code() -> None:
    """验证每个采集面端点仅要求单个权限码。"""
    spread = [
        f"{method} {path}"
        for path, method, expected in EXPECTED
        if len(expected) != 1
    ]
    assert spread == []


def test_no_read_endpoint_demands_a_write_code() -> None:
    """验证采集面读取端点仅要求查看权限。"""
    wrong = [
        f"GET {path}"
        for path, method, expected in EXPECTED
        if method == "GET" and expected != VIEW
    ]
    assert wrong == []


def test_no_mutating_endpoint_is_satisfied_by_the_read_code() -> None:
    """验证变更类与操作类端点不得仅靠查看权限放行。"""
    leaky = [
        f"{method} {path}"
        for path, method, expected in EXPECTED
        if method != "GET"
        and expected == VIEW
        and not path.endswith(":aggregate")
    ]
    assert leaky == []


@pytest.mark.parametrize(("path", "method"), FIELD_ACTIONS)
def test_a_field_action_beats_the_prefix_fallback(
    path: str, method: str
) -> None:
    """验证设备操作端点优先匹配动作规则并要求操作权限。

    Args: path, method。
    """
    rule = find_rule(catalog_rule_views(), path=path, method=method)
    assert rule is not None
    assert ":" in rule.path_pattern.rsplit("/", maxsplit=1)[-1]
    assert rule.permission_codes == OPERATE


def test_aggregating_history_stays_on_the_read_code() -> None:
    """验证历史聚合端点仅要求查看权限。"""
    rule = find_rule(
        catalog_rule_views(), path=f"{HISTORIES}:aggregate", method="POST"
    )
    assert rule is not None
    assert rule.path_pattern.endswith(":aggregate")
    assert rule.permission_codes == VIEW


def test_a_viewer_can_read_but_neither_configure_nor_touch_the_field() -> None:
    """验证只读角色仅拥有采集查看权限。"""
    viewer = frozenset(
        next(
            role for role in catalog.ROLES if role.name == catalog.ROLE_VIEWER
        ).codes
    )
    assert viewer >= VIEW
    assert not viewer >= OPERATE
    assert not viewer >= MANAGE


def test_configuring_points_does_not_grant_writing_to_the_field() -> None:
    """验证配置管理权限不包含点位写入操作权限。"""
    configurer = VIEW | MANAGE
    rule = find_rule(catalog_rule_views(), path=f"{POINT}:write", method="POST")
    assert rule is not None
    assert not rule.permission_codes <= configurer


@pytest.mark.parametrize(
    "encoded",
    [
        f"{PLATFORM_PREFIX}/%63ollect-points/{SAMPLE_ID}:write",
        f"{POINT}%3Awrite",
        f"{POINT}:%77rite",
    ],
    ids=["encoded-resource", "encoded-colon", "encoded-verb"],
)
def test_percent_encoding_does_not_steer_the_write_to_the_fallback(
    encoded: str,
) -> None:
    """验证百分号编码路径与原路径匹配相同权限规则。

    Args: encoded。
    """
    views = catalog_rule_views()
    plain = find_rule(views, path=f"{POINT}:write", method="POST")
    assert find_rule(views, path=encoded, method="POST") == plain


def test_the_internal_collect_plan_has_no_seeded_rule() -> None:
    """验证内部采集计划接口不存在对外授权规则。"""
    assert (
        find_rule(catalog_rule_views(), path=INTERNAL_PLAN, method="GET")
        is None
    )
