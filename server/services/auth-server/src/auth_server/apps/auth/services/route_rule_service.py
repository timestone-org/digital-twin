"""提供路由权限规则管理及供鉴权使用的规则读取缓存能力。"""

import uuid
from dataclasses import dataclass, field
from datetime import datetime

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.crud import route_rule_crud
from auth_server.apps.auth.crud.route_rule import DEFAULT_ORDER, SORTABLE
from auth_server.apps.auth.models import RouteRule
from auth_server.apps.auth.schemas import (
    RouteRuleCreateIn,
    RouteRuleOut,
    RouteRuleUpdateIn,
)
from auth_server.apps.auth.services import audit
from auth_server.apps.auth.services.grant_service import (
    resolve_permission_ids,
)
from auth_server.apps.auth.services.identity import Operation
from auth_server.apps.auth.services.matching import RuleView
from auth_server.apps.auth.services.presenters import to_route_rule_out
from lib.db import after_commit
from lib.errors import Conflict, NotFound
from lib.utils.timeutils import Clock, utcnow
from lib.web import Page, PageParams

TARGET_TYPE = "route_rule"  # 审计目标类型
DEFAULT_CACHE_TTL_S = 10.0  # 规则缓存默认过期秒数


@dataclass
class RouteRuleCache:
    """维护鉴权使用的路由规则缓存并支持按需失效。"""

    ttl_s: float = DEFAULT_CACHE_TTL_S
    clock: Clock = utcnow
    _rules: list[RuleView] = field(default_factory=list[RuleView])
    _loaded_at: datetime | None = None
    _generation: int = 0

    async def rules(self, session: AsyncSession) -> list[RuleView]:
        """获取当前有效的路由规则集合。

        Args: session。
        """
        now = self.clock()
        if self._loaded_at is not None:
            age = (now - self._loaded_at).total_seconds()
            if age < self.ttl_s:
                return self._rules
        generation = self._generation
        rows = await route_rule_crud.list_enabled(session)
        views = [_to_view(row) for row in rows]
        if generation == self._generation:
            self._rules = views
            self._loaded_at = now
        return views

    def invalidate(self) -> None:
        """使当前缓存失效以便后续重新加载。"""
        self._generation += 1
        self._loaded_at = None


def _to_view(rule: RouteRule) -> RuleView:
    """将路由规则实体转换为判定视图。

    Args: rule。
    """
    return RuleView(
        path_pattern=rule.path_pattern,
        http_method=rule.http_method,
        permission_codes=frozenset(rule.permission_codes),
        match_mode=rule.match_mode,
        priority=rule.priority,
    )


async def list_rules(
    session: AsyncSession,
    *,
    keyword: str | None,
    is_enabled: bool | None,
    page: PageParams,
    sort: str | None,
) -> Page[RouteRuleOut]:
    """分页查询路由规则列表。

    Args: session, keyword, is_enabled, page, sort。
    """
    statement = route_rule_crud.order_by_whitelist(
        route_rule_crud.build_query(keyword=keyword, is_enabled=is_enabled),
        sort=sort,
        allowed=dict(SORTABLE),
        default=DEFAULT_ORDER,
    )
    rows, total = await route_rule_crud.list_page(
        session, statement=statement, offset=page.offset, limit=page.size
    )
    return Page[RouteRuleOut](
        items=[to_route_rule_out(row) for row in rows],
        page=page.page,
        size=page.size,
        total=total,
    )


async def get_rule(session: AsyncSession, rule_id: uuid.UUID) -> RouteRuleOut:
    """查询指定路由规则详情。

    Args: session, rule_id。
    """
    return to_route_rule_out(await _require_rule(session, rule_id))


async def create_rule(
    session: AsyncSession,
    operation: Operation,
    *,
    payload: RouteRuleCreateIn,
    cache: RouteRuleCache,
) -> RouteRuleOut:
    """新增路由规则并安排提交后失效缓存。

    Args: session, operation, payload, cache。
    """
    await resolve_permission_ids(session, frozenset(payload.permission_codes))
    rule = RouteRule(
        path_pattern=payload.path_pattern,
        http_method=payload.http_method,
        permission_codes=sorted(set(payload.permission_codes)),
        match_mode=payload.match_mode,
        priority=payload.priority,
        is_enabled=payload.is_enabled,
        description=payload.description,
    )
    session.add(rule)
    await _flush(session)
    _audit(
        session,
        operation,
        audit.ACTION_ROUTE_RULE_CREATED,
        rule,
        audit.Change(after=_snapshot(rule)),
    )
    _invalidate_after_commit(session, cache)
    return to_route_rule_out(rule)


async def update_rule(
    session: AsyncSession,
    operation: Operation,
    *,
    rule_id: uuid.UUID,
    payload: RouteRuleUpdateIn,
    cache: RouteRuleCache,
) -> RouteRuleOut:
    """更新路由规则并安排提交后失效缓存。

    Args: session, operation, rule_id, payload, cache。
    """
    rule = await _require_rule(session, rule_id)
    changes = payload.model_dump(exclude_unset=True)
    codes = changes.get("permission_codes")
    if codes is not None:
        await resolve_permission_ids(session, frozenset(codes))
        changes["permission_codes"] = sorted(set(codes))
    before = _snapshot(rule)
    route_rule_crud.apply_changes(rule, changes)
    await _flush(session)
    _audit(
        session,
        operation,
        audit.ACTION_ROUTE_RULE_UPDATED,
        rule,
        audit.Change(before=before, after=_snapshot(rule)),
    )
    _invalidate_after_commit(session, cache)
    return to_route_rule_out(rule)


async def delete_rule(
    session: AsyncSession,
    operation: Operation,
    *,
    rule_id: uuid.UUID,
    cache: RouteRuleCache,
) -> None:
    """删除路由规则并安排提交后失效缓存。

    Args: session, operation, rule_id, cache。
    """
    rule = await _require_rule(session, rule_id)
    _audit(
        session,
        operation,
        audit.ACTION_ROUTE_RULE_DELETED,
        rule,
        audit.Change(before=_snapshot(rule)),
    )
    await route_rule_crud.delete(session, rule)
    _invalidate_after_commit(session, cache)


def _invalidate_after_commit(
    session: AsyncSession, cache: RouteRuleCache
) -> None:
    """注册事务提交后的缓存失效回调。

    Args: session, cache。
    """

    async def invalidate() -> None:
        """触发规则缓存失效。"""
        cache.invalidate()

    after_commit(session, invalidate)


async def _require_rule(session: AsyncSession, rule_id: uuid.UUID) -> RouteRule:
    """按 ID 获取路由规则，不存在时报错。

    Args: session, rule_id。
    """
    rule = await route_rule_crud.get(session, rule_id)
    if rule is None:
        raise NotFound("路由规则不存在")
    return rule


def _snapshot(rule: RouteRule) -> dict[str, object]:
    """生成路由规则的审计快照。

    Args: rule。
    """
    return {
        "path_pattern": rule.path_pattern,
        "http_method": rule.http_method,
        "permission_codes": sorted(rule.permission_codes),
        "match_mode": rule.match_mode,
        "priority": rule.priority,
        "is_enabled": rule.is_enabled,
    }


def _audit(
    session: AsyncSession,
    operation: Operation,
    action: str,
    rule: RouteRule,
    change: audit.Change = audit.NO_CHANGE,
) -> None:
    """记录路由规则管理操作的审计日志。

    Args: session, operation, action, rule, change。
    """
    audit.record(
        session,
        audit.Entry(
            actor=operation.operator.user,
            action=action,
            target_type=TARGET_TYPE,
            target_id=str(rule.id),
            change=change,
            source_ip=operation.source_ip,
        ),
    )


async def _flush(session: AsyncSession) -> None:
    """刷新会话并将规则唯一性冲突转换为业务冲突错误。

    Args: session。
    """
    try:
        await session.flush()
    except IntegrityError as error:
        raise Conflict("同一路径与方法的规则已存在") from error
