"""将业务路由声明的权限投影到 MCP 详情；边缘规则仍在执行时生效。"""

from collections.abc import Sequence

from fastapi import APIRouter
from fastapi.routing import APIRoute
from starlette.routing import BaseRoute

from lib.web.authdeps import REQUIRED_CODES_ATTR, REQUIRED_MODE_ATTR

type GuardIndex = dict[tuple[str, str], list[dict[str, object]]]


def route_guards(routes: Sequence[BaseRoute]) -> GuardIndex:
    """读取各个 include_router 挂载的路由依赖。Args: routes。"""
    result: GuardIndex = {}
    pending = list(routes)
    while pending:
        route = pending.pop()
        if isinstance(route, APIRoute):
            guards = _guards(route)
            for method in route.methods or ():
                result[route.path, method.lower()] = guards
        nested = getattr(route, "original_router", None)
        if isinstance(nested, APIRouter):
            pending.extend(nested.routes)
    return result


def _guards(route: APIRoute) -> list[dict[str, object]]:
    """提取单条路由声明的权限码与匹配模式。Args: route。"""
    declared: list[dict[str, object]] = []
    pending = list(route.dependant.dependencies)
    while pending:
        dependency = pending.pop()
        codes: frozenset[str] | None = getattr(
            dependency.call, REQUIRED_CODES_ATTR, None
        )
        if codes is not None:
            guard: dict[str, object] = {
                "codes": sorted(codes),
                "mode": getattr(dependency.call, REQUIRED_MODE_ATTR, "all"),
            }
            if guard not in declared:
                declared.append(guard)
        pending.extend(dependency.dependencies)
    return declared
