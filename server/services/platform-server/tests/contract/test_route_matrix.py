"""验证平台对外与内部路由的权限码声明与授权口径一致。"""

import re
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute

from contract.dataset_expectations import (
    DATASET_BACKFILLED,
    DATASET_OVERRIDDEN,
    DATASET_RECORD_READS,
    dataset_expectation,
)
from platform_server.apps.collect.api import ROUTERS as COLLECT_ROUTERS
from platform_server.apps.collect.catalog import (
    COLLECT_MANAGE,
    COLLECT_OPERATE,
    COLLECT_VIEW,
    LLM_MANAGE,
    LLM_VIEW,
)
from platform_server.apps.collect.deps import require_service_key
from platform_server.apps.dashboard.api import ROUTERS as DASHBOARD_ROUTERS
from platform_server.apps.dashboard.catalog import (
    DASHBOARD_EDIT,
    DASHBOARD_MANAGE,
    DASHBOARD_VIEW,
)
from platform_server.apps.dataset.api import ROUTERS as DATASET_ROUTERS
from platform_server.apps.dataset.catalog import (
    DATASET_VIEW,
)
from platform_server.apps.hvac.api import ROUTERS as HVAC_ROUTERS
from platform_server.apps.hvac.catalog import AC_MANAGE, AC_VIEW
from platform_server.apps.modeling.catalog import (
    MODELING_PUBLISH,
    MODELING_VIEW,
)
from platform_server.apps.runtime_params.api import (
    ROUTERS as RUNTIME_PARAM_ROUTERS,
)
from platform_server.deps import (
    REQUIRED_CODES_ATTR,
    REQUIRED_MODE_ATTR,
    get_session,
)
from platform_server.settings import API_PREFIX, INTERNAL_PREFIX

ROUTERS = (  # 纳入权限矩阵核验的业务路由集合
    *HVAC_ROUTERS,
    *DASHBOARD_ROUTERS,
    *COLLECT_ROUTERS,
    *DATASET_ROUTERS,
    *RUNTIME_PARAM_ROUTERS,
)

SAMPLE_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6"  # 路径参数占位标识
_PARAM = re.compile(r"\{[^}]+\}")  # 路径参数占位符匹配正则

EXPECTED: dict[str, frozenset[str]] = {  # 按请求方法兜底的默认权限映射
    "GET": frozenset({AC_VIEW}),
    "POST": frozenset({AC_MANAGE}),
    "PUT": frozenset({AC_MANAGE}),
    "PATCH": frozenset({AC_MANAGE}),
    "DELETE": frozenset({AC_MANAGE}),
}
# 空调专用路由权限映射
HVAC_PERMISSIONS: dict[tuple[str, str], frozenset[str]] = {
    (f"{API_PREFIX}/ac-models/{{model_id}}:predict", "POST"): frozenset(
        {AC_VIEW}
    ),
    (
        f"{API_PREFIX}/ac-models/{{model_id}}:predict-shutdown-loss",
        "POST",
    ): frozenset({AC_VIEW}),
    (f"{API_PREFIX}/ac-models/{{model_id}}:recommend", "POST"): frozenset(
        {AC_VIEW}
    ),
    (f"{API_PREFIX}/ac-datasets/{{dataset}}/source-objects", "GET"): frozenset(
        {AC_MANAGE}
    ),
    (
        f"{API_PREFIX}/ac-models/{{model_id}}/workflow-bindings",
        "PUT",
    ): frozenset({AC_MANAGE, MODELING_PUBLISH}),
    (
        f"{API_PREFIX}/ac-models/{{model_id}}/workflow-candidates",
        "GET",
    ): frozenset({AC_VIEW, MODELING_VIEW}),
}

DASHBOARD_PREFIXES = (  # 大屏域路由前缀集合
    f"{API_PREFIX}/dashboard-projects",
    f"{API_PREFIX}/dashboard-templates",
    f"{API_PREFIX}/dashboards",
    f"{API_PREFIX}/dashboard-nodes",
    f"{API_PREFIX}/dashboard-bindings",
    f"{API_PREFIX}/module-types",
)
DASHBOARD_MANAGED = (  # 需管理权限的大屏写操作路由
    (f"{API_PREFIX}/dashboard-projects", "POST"),
    (f"{API_PREFIX}/dashboard-projects/{{project_id}}", "PATCH"),
    (f"{API_PREFIX}/dashboard-projects/{{project_id}}", "DELETE"),
    (f"{API_PREFIX}/dashboards", "POST"),
    (f"{API_PREFIX}/dashboards/{{dashboard_id}}", "DELETE"),
    (f"{API_PREFIX}/dashboards/{{dashboard_id}}:duplicate", "POST"),
    (f"{API_PREFIX}/dashboards:import", "POST"),
    (f"{API_PREFIX}/dashboards/{{dashboard_id}}:publish", "POST"),
    (f"{API_PREFIX}/dashboards/{{dashboard_id}}:unpublish", "POST"),
    (f"{API_PREFIX}/dashboard-templates", "POST"),
    (f"{API_PREFIX}/dashboard-templates/{{template_id}}", "DELETE"),
    (f"{API_PREFIX}/dashboard-templates/{{template_id}}:instantiate", "POST"),
)
DASHBOARD_MANAGED_READS = (  # 需管理权限的大屏读取路由
    (f"{API_PREFIX}/dashboards/{{dashboard_id}}/publication", "GET"),
)
DASHBOARD_READ_ACTIONS = (  # 按读权限放行的大屏动作路由
    (f"{API_PREFIX}/dashboards/{{dashboard_id}}:validate", "POST"),
    (f"{API_PREFIX}/dashboards/{{dashboard_id}}:export", "POST"),
    (f"{API_PREFIX}/dashboards/{{dashboard_id}}:verify-interactions", "POST"),
    (f"{API_PREFIX}/dashboards/{{dashboard_id}}:live-runtime", "POST"),
    (f"{API_PREFIX}/dashboards/{{dashboard_id}}:twin3d-inspect", "POST"),
    (f"{API_PREFIX}/dashboards/{{dashboard_id}}/snapshots:compare", "POST"),
)


COLLECT_PREFIXES = (  # 采集域路由前缀集合
    f"{API_PREFIX}/collect-sources",
    f"{API_PREFIX}/collect-points",
    f"{API_PREFIX}/collect-point-matches",
    f"{API_PREFIX}/collect-runtime-params",
    f"{API_PREFIX}/point-histories",
)
COLLECT_OPERATED = (  # 需设备操作权限的采集动作路由
    (f"{API_PREFIX}/collect-sources/{{source_id}}:test", "POST"),
    (f"{API_PREFIX}/collect-sources/{{source_id}}:browse", "POST"),
    (f"{API_PREFIX}/collect-sources/{{source_id}}:browse-subtree", "POST"),
    (f"{API_PREFIX}/collect-points/{{point_id}}:write", "POST"),
)
# 按读权限放行的采集动作路由
COLLECT_READ_ACTIONS = ((f"{API_PREFIX}/point-histories:aggregate", "POST"),)


def collect_expectation(path: str, method: str) -> frozenset[str] | None:
    """计算采集域路由应声明的权限码。Args: path, method。"""
    if not any(path.startswith(prefix) for prefix in COLLECT_PREFIXES):
        return None
    if method == "GET" or (path, method) in COLLECT_READ_ACTIONS:
        return frozenset({COLLECT_VIEW})
    if (path, method) in COLLECT_OPERATED:
        return frozenset({COLLECT_OPERATE})
    return frozenset({COLLECT_MANAGE})


def llm_expectation(path: str, method: str) -> frozenset[str] | None:
    """计算大模型管理面路由应声明的权限码。Args: path, method。"""
    if not path.startswith(f"{API_PREFIX}/llm-"):
        return None
    if method == "GET":
        return frozenset({LLM_VIEW})
    return frozenset({LLM_MANAGE})


RUNTIME_PARAM_PREFIX = f"{API_PREFIX}/runtime-params"  # 运行参数路由前缀


def runtime_param_expectation(path: str, method: str) -> frozenset[str] | None:
    """计算运行参数域路由应声明的权限码。Args: path, method。"""
    for prefix, (read_code, write_code) in {
        "report-schedules/runtime-params": ("report:view", "report:schedule"),
        "modeling-runtime-params": ("modeling:view", "modeling:manage"),
        "ac-runtime-params": ("ac:view", "ac:manage"),
        "collect-live-runtime-params": ("collect:view", "collect:manage"),
    }.items():
        if path.startswith(f"{API_PREFIX}/{prefix}"):
            return frozenset({read_code if method == "GET" else write_code})
    if not path.startswith(RUNTIME_PARAM_PREFIX):
        return None
    if method == "GET":
        return frozenset({DASHBOARD_VIEW})
    return frozenset({DASHBOARD_EDIT})


def dashboard_expectation(path: str, method: str) -> frozenset[str] | None:
    """计算大屏域路由应声明的权限码。Args: path, method。"""
    if not any(path.startswith(prefix) for prefix in DASHBOARD_PREFIXES):
        return None
    if (path, method) in DASHBOARD_MANAGED_READS:
        return frozenset({DASHBOARD_MANAGE})
    if method == "GET" or (path, method) in DASHBOARD_READ_ACTIONS:
        return frozenset({DASHBOARD_VIEW})
    if (path, method) in DASHBOARD_MANAGED:
        return frozenset({DASHBOARD_MANAGE})
    return frozenset({DASHBOARD_EDIT})


# 公开大屏匿名访问路径
PUBLIC_DASHBOARD_PATH = f"{API_PREFIX}/public-dashboards/{{public_token}}"
# 公开大屏最新台账数据路径
PUBLIC_DATASET_LATEST_PATH = f"{PUBLIC_DASHBOARD_PATH}/dataset-latest"

UNGUARDED = frozenset(  # 免权限校验的探针、文档与公开路径集合
    {
        f"{API_PREFIX}/health",
        f"{API_PREFIX}/ready",
        f"{API_PREFIX}/docs",
        f"{API_PREFIX}/redoc",
        f"{API_PREFIX}/openapi.json",
        PUBLIC_DASHBOARD_PATH,
        PUBLIC_DATASET_LATEST_PATH,
        f"{API_PREFIX}/public-assets/{{asset_id}}/{{variant}}",
    }
)


def build_app() -> FastAPI:
    """构建仅挂载业务路由的测试应用实例。"""
    app = FastAPI()
    for router in ROUTERS:
        app.include_router(router)
    return app


def iter_routes(app: FastAPI) -> Iterator[APIRoute]:
    """遍历应用挂载的全部接口路由定义。Args: app。"""
    stack: list[Any] = list(app.routes)
    while stack:
        item = stack.pop()
        if isinstance(item, APIRoute):
            yield item
        for attribute in ("routes", "original_router"):
            nested = getattr(item, attribute, None)
            if nested is None:
                continue
            stack.extend(nested if isinstance(nested, list) else [nested])


def gate_two_requirement(route: APIRoute) -> tuple[frozenset[str], str]:
    """读取路由声明的权限码集合与判定模式。Args: route。"""
    codes: set[str] = set()
    mode = "all"
    pending = list(route.dependant.dependencies)
    while pending:
        dependency = pending.pop()
        declared = getattr(dependency.call, REQUIRED_CODES_ATTR, None)
        if declared is not None:
            codes |= set(declared)
            mode = getattr(dependency.call, REQUIRED_MODE_ATTR, "all")
        pending.extend(dependency.dependencies)
    return frozenset(codes), mode


def internal_routes() -> list[tuple[str, str]]:
    """收集内部服务面全部路径与方法组合。"""
    result: list[tuple[str, str]] = []
    for route in iter_routes(build_app()):
        if not route.path.startswith(INTERNAL_PREFIX):
            continue
        result.extend(
            (route.path, method)
            for method in sorted(route.methods or set())
            if method not in {"HEAD", "OPTIONS"}
        )
    return result


def public_routes() -> list[tuple[str, str]]:
    """收集对外业务面全部路径与方法组合。"""
    result: list[tuple[str, str]] = []
    for route in iter_routes(build_app()):
        if route.path in UNGUARDED or route.path.startswith(INTERNAL_PREFIX):
            continue
        for method in sorted(route.methods or set()):
            if method in {"HEAD", "OPTIONS"}:
                continue
            result.append((route.path, method))
    return result


ROUTE_CASES = public_routes()  # 对外业务路由测试用例集合


def test_the_route_table_was_actually_scanned() -> None:
    """验证对外业务路由扫描结果非空。"""
    assert len(ROUTE_CASES) > 0


def test_every_public_route_lives_under_the_service_prefix() -> None:
    """验证所有对外业务路由均挂载在服务统一前缀下。"""
    stray = [path for path, _ in ROUTE_CASES if not path.startswith(API_PREFIX)]
    assert stray == []


@pytest.mark.parametrize(
    ("path", "method"),
    ROUTE_CASES,
    ids=[f"{method} {path}" for path, method in ROUTE_CASES],
)
def test_gate_two_requires_the_code_gate_one_requires(
    path: str, method: str
) -> None:
    """验证每条对外路由声明的权限码与预期口径一致。Args: path, method。"""
    route = next(
        item
        for item in iter_routes(build_app())
        if item.path == path and method in (item.methods or set())
    )
    codes, mode = gate_two_requirement(route)
    expected = (
        dashboard_expectation(path, method)
        or collect_expectation(path, method)
        or llm_expectation(path, method)
        or runtime_param_expectation(path, method)
        or dataset_expectation(path, method)
        or HVAC_PERMISSIONS.get((path, method), EXPECTED[method])
    )
    assert codes == expected
    assert mode == "all"


def test_every_dashboard_route_carries_exactly_one_dashboard_code() -> None:
    """验证每条大屏路由仅要求单一互斥权限码。"""
    spread = [
        f"{method} {path}"
        for path, method in ROUTE_CASES
        if (expected := dashboard_expectation(path, method)) is not None
        and len(expected) != 1
    ]
    assert spread == []


def test_the_dashboard_face_was_actually_covered() -> None:
    """验证大屏域路由覆盖数量符合预期。"""
    covered = [
        (path, method)
        for path, method in ROUTE_CASES
        if dashboard_expectation(path, method) is not None
    ]
    assert len(covered) == 66


def test_every_manage_entry_still_points_at_a_live_route() -> None:
    """验证大屏特殊权限清单中的条目均对应现存路由。"""
    assert set(DASHBOARD_MANAGED) <= set(ROUTE_CASES)
    assert set(DASHBOARD_MANAGED_READS) <= set(ROUTE_CASES)
    assert set(DASHBOARD_READ_ACTIONS) <= set(ROUTE_CASES)


def test_every_dataset_narrowing_still_points_at_a_live_route() -> None:
    """验证台账特殊权限清单中的条目均对应现存路由。"""
    assert set(DATASET_OVERRIDDEN) <= set(ROUTE_CASES)
    assert set(DATASET_BACKFILLED) <= set(ROUTE_CASES)


def test_the_dataset_record_reads_stay_on_the_view_code() -> None:
    """验证台账记录读取路由均保持查看权限口径。"""
    assert [
        path
        for path in DATASET_RECORD_READS
        if dataset_expectation(path, "GET") != frozenset({DATASET_VIEW})
    ] == []


def test_every_hvac_permission_entry_points_at_a_live_route() -> None:
    """验证空调专用权限清单中的条目均对应现存路由。"""
    assert set(HVAC_PERMISSIONS) <= set(ROUTE_CASES)


def test_no_public_route_is_left_unguarded() -> None:
    """验证不存在未声明权限码的对外业务路由。"""
    unguarded = [
        f"{method} {path}"
        for path, method in ROUTE_CASES
        if not gate_two_requirement(
            next(
                item
                for item in iter_routes(build_app())
                if item.path == path and method in (item.methods or set())
            )
        )[0]
    ]
    assert unguarded == []


def test_anonymous_routes_only_expose_dashboards_and_model_bytes() -> None:
    """验证匿名路由仅暴露探针、文档、公开大屏与公开模型资源。"""
    probes = {
        f"{API_PREFIX}/health",
        f"{API_PREFIX}/ready",
        f"{API_PREFIX}/docs",
        f"{API_PREFIX}/redoc",
        f"{API_PREFIX}/openapi.json",
    }

    assert UNGUARDED - probes == {
        PUBLIC_DASHBOARD_PATH,
        PUBLIC_DATASET_LATEST_PATH,
        f"{API_PREFIX}/public-assets/{{asset_id}}/{{variant}}",
    }


def test_the_public_dashboard_route_really_exists() -> None:
    """验证公开大屏匿名访问路由仍已注册。"""
    paths = {route.path for route in iter_routes(build_app())}

    assert PUBLIC_DASHBOARD_PATH in paths


def test_public_dataset_latest_cannot_select_other_tables_or_columns() -> None:
    """验证公开大屏台账读取接口不开放自定义查询参数。"""
    route = next(
        route
        for route in iter_routes(build_app())
        if route.path == PUBLIC_DATASET_LATEST_PATH
    )

    assert route.methods == {"GET"}
    assert route.dependant.query_params == []


def test_action_endpoints_are_post_only() -> None:
    """验证所有动作端点均仅允许 POST 请求方法。"""
    wrong = [
        f"{method} {path}"
        for path, method in ROUTE_CASES
        if ":" in path.rsplit("/", maxsplit=1)[-1] and method != "POST"
    ]
    assert wrong == []


def test_path_parameters_are_substitutable_identifiers() -> None:
    """验证所有对外路由路径参数均为可替换标识占位符。"""
    for path, _ in ROUTE_CASES:
        assert "{" not in _PARAM.sub(SAMPLE_ID, path)


INTERNAL_CASES = internal_routes()  # 内部服务路由测试用例集合


def test_the_internal_face_was_actually_scanned() -> None:
    """验证内部服务路由扫描数量符合预期。"""
    assert len(INTERNAL_CASES) == 1


@pytest.mark.parametrize(
    ("path", "method"),
    INTERNAL_CASES,
    ids=[f"{method} {path}" for path, method in INTERNAL_CASES],
)
def test_every_internal_route_demands_the_service_key(
    path: str, method: str
) -> None:
    """验证所有内部路由均要求服务级密钥校验。Args: path, method。"""
    route = next(
        item
        for item in iter_routes(build_app())
        if item.path == path and method in (item.methods or set())
    )
    guards = {dependency.call for dependency in route.dependant.dependencies}
    assert require_service_key in guards


def test_no_internal_route_leaks_into_the_public_face() -> None:
    """验证内部路由不会混入对外业务路由列表。"""
    assert [path for path, _ in ROUTE_CASES if INTERNAL_PREFIX in path] == []


def test_every_collect_route_carries_exactly_one_collect_code() -> None:
    """验证每条采集路由仅要求单一互斥权限码。"""
    spread = [
        f"{method} {path}"
        for path, method in ROUTE_CASES
        if (expected := collect_expectation(path, method)) is not None
        and len(expected) != 1
    ]
    assert spread == []


def test_the_collect_face_was_actually_covered() -> None:
    """验证采集域路由覆盖数量与关键端点符合预期。"""
    covered = [
        (path, method)
        for path, method in ROUTE_CASES
        if collect_expectation(path, method) is not None
    ]
    assert len(covered) == 26
    for verb in ("create", "replace"):
        assert (
            f"{API_PREFIX}/collect-sources:{verb}-client-certificate",
            "POST",
        ) in covered
    assert (
        f"{API_PREFIX}/collect-sources:read-client-certificate",
        "POST",
    ) in covered
    assert (f"{API_PREFIX}/point-histories/latest", "GET") in covered
    assert (f"{API_PREFIX}/collect-points:import", "POST") in covered
    assert (
        f"{API_PREFIX}/collect-sources:discover-certificate",
        "POST",
    ) in covered


def test_every_field_action_still_points_at_a_live_route() -> None:
    """验证采集特殊动作权限清单中的条目均对应现存路由。"""
    assert set(COLLECT_OPERATED) <= set(ROUTE_CASES)
    assert set(COLLECT_READ_ACTIONS) <= set(ROUTE_CASES)


def test_every_dataset_route_carries_exactly_one_dataset_code() -> None:
    """验证每条台账路由仅要求单一互斥权限码。"""
    spread = [
        f"{method} {path}"
        for path, method in ROUTE_CASES
        if (expected := dataset_expectation(path, method)) is not None
        and len(expected) != 1
    ]
    assert spread == []


def test_the_dataset_face_was_actually_covered() -> None:
    """验证台账域路由覆盖数量符合预期。"""
    covered = [
        (path, method)
        for path, method in ROUTE_CASES
        if dataset_expectation(path, method) is not None
    ]
    assert len(covered) == 38


def test_every_route_takes_its_session_from_the_one_place() -> None:
    """验证所有路由均复用同一数据库会话依赖入口。"""
    seen: set[object] = set()
    for route in iter_routes(build_app()):
        pending = list(route.dependant.dependencies)
        while pending:
            dependency = pending.pop()
            name = getattr(dependency.call, "__name__", "")
            if name == "get_session":
                seen.add(dependency.call)
            pending.extend(dependency.dependencies)
    assert seen == {get_session}
